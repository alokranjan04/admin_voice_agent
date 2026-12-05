/*
 * TYJ Voice Client — browser side of the Gemini Live voice gateway.
 * Plain JS (no build step) so it serves the React app and the embeddable widgets alike.
 *
 *   const client = new TYJVoiceClient({ appUrl: 'https://tellyourjourney.com', onStatus, onTranscript, onVolume, onError, onEvent });
 *   await client.start({ assistantId, orgId, agentId, metadata: { userName, userEmail, userPhone }, textOnly });
 *   client.setMuted(true); client.sendText('hello'); client.stop();
 *
 * Audio: mic → AudioWorklet → PCM16 16 kHz binary frames → gateway /web
 *        gateway → PCM16 24 kHz binary frames → gapless scheduled playback
 */
(function (global) {
    'use strict';

    var CAPTURE_WORKLET = [
        'class PcmCapture extends AudioWorkletProcessor {',
        '  constructor() { super(); this.ratio = sampleRate / 16000; this.pos = 0; this.buf = []; this.level = 0; }',
        '  process(inputs) {',
        '    var ch = inputs[0] && inputs[0][0];',
        '    if (!ch) return true;',
        '    var sum = 0;',
        '    for (var i = 0; i < ch.length; i++) sum += ch[i] * ch[i];',
        '    this.level = Math.sqrt(sum / ch.length);',
        '    while (this.pos < ch.length) {',
        '      var i0 = Math.floor(this.pos), f = this.pos - i0;',
        '      var s = ch[i0] + ((i0 + 1 < ch.length ? ch[i0 + 1] : ch[i0]) - ch[i0]) * f;',
        '      this.buf.push(s);',
        '      this.pos += this.ratio;',
        '    }',
        '    this.pos -= ch.length;',
        '    if (this.buf.length >= 640) {',  // 40 ms at 16 kHz
        '      var out = new Int16Array(this.buf.length);',
        '      for (var j = 0; j < this.buf.length; j++) { var v = Math.max(-1, Math.min(1, this.buf[j])); out[j] = v < 0 ? v * 0x8000 : v * 0x7fff; }',
        '      this.port.postMessage({ pcm: out.buffer, level: this.level }, [out.buffer]);',
        '      this.buf = [];',
        '    }',
        '    return true;',
        '  }',
        '}',
        'registerProcessor("tyj-pcm-capture", PcmCapture);'
    ].join('\n');

    function TYJVoiceClient(opts) {
        opts = opts || {};
        this.appUrl = (opts.appUrl || '').replace(/\/$/, '');
        this.onStatus = opts.onStatus || function () { };
        this.onTranscript = opts.onTranscript || function () { };
        this.onVolume = opts.onVolume || function () { };
        this.onError = opts.onError || function () { };
        this.onEvent = opts.onEvent || function () { };
        this.status = 'disconnected';
        this.muted = false;
        this.textOnly = false;
        this._ws = null;
        this._mic = null;
        this._capCtx = null;
        this._node = null;
        this._playCtx = null;
        this._analyser = null;
        this._nextTime = 0;
        this._sources = [];
        this._micLevel = 0;
        this._volTimer = null;
        this._ended = false;
    }

    TYJVoiceClient.prototype._setStatus = function (s) {
        if (this.status === s) return;
        this.status = s;
        try { this.onStatus(s); } catch (e) { console.error(e); }
    };

    /** Create audio contexts synchronously inside the click handler (Safari/iOS autoplay rules). */
    TYJVoiceClient.prototype._prepareAudio = function () {
        var AC = global.AudioContext || global.webkitAudioContext;
        if (!this._playCtx) {
            try { this._playCtx = new AC({ sampleRate: 24000 }); } catch (e) { this._playCtx = new AC(); }
            this._analyser = this._playCtx.createAnalyser();
            this._analyser.fftSize = 512;
            this._analyser.connect(this._playCtx.destination);
        }
        if (this._playCtx.state === 'suspended') this._playCtx.resume();
        if (!this.textOnly && !this._capCtx) {
            this._capCtx = new AC();
            if (this._capCtx.state === 'suspended') this._capCtx.resume();
        }
    };

    TYJVoiceClient.prototype.start = async function (params) {
        params = params || {};
        if (this.status !== 'disconnected') return;
        this.textOnly = !!params.textOnly;
        this.muted = !!params.textOnly;
        this._ended = false;
        this._setStatus('connecting');
        try {
            this._prepareAudio();
            var res = await fetch(this.appUrl + '/api/voice/session', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    assistantId: params.assistantId || undefined,
                    orgId: params.orgId || undefined,
                    agentId: params.agentId || undefined,
                    config: params.config || undefined,
                    metadata: params.metadata || {},
                    textOnly: this.textOnly
                })
            });
            var data = await res.json().catch(function () { return {}; });
            if (!res.ok) throw new Error(data.error || ('Session request failed (' + res.status + ')'));
            if (!this.textOnly) await this._startMic();
            this._openSocket(data.wsUrl);
        } catch (e) {
            this._fail(e && e.message ? e.message : String(e));
        }
    };

    TYJVoiceClient.prototype._startMic = async function () {
        this._mic = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
        });
        var url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'application/javascript' }));
        await this._capCtx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        var src = this._capCtx.createMediaStreamSource(this._mic);
        this._node = new AudioWorkletNode(this._capCtx, 'tyj-pcm-capture');
        var self = this;
        this._node.port.onmessage = function (ev) {
            self._micLevel = self.muted ? 0 : ev.data.level;
            if (!self.muted && self._ws && self._ws.readyState === 1) self._ws.send(ev.data.pcm);
        };
        src.connect(this._node);
        // Keep the graph pulling without making the mic audible.
        var sink = this._capCtx.createGain();
        sink.gain.value = 0;
        this._node.connect(sink);
        sink.connect(this._capCtx.destination);
    };

    TYJVoiceClient.prototype._openSocket = function (wsUrl) {
        var self = this;
        var ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        this._ws = ws;
        ws.onmessage = function (ev) {
            if (typeof ev.data !== 'string') {
                if (!self.textOnly) self._play(ev.data);
                return;
            }
            var msg;
            try { msg = JSON.parse(ev.data); } catch (e) { return; }
            try { self.onEvent(msg); } catch (e) { console.error(e); }
            if (msg.type === 'status' && msg.status === 'connected') self._setStatus('connected');
            else if (msg.type === 'transcript') self.onTranscript(msg.role, msg.text);
            else if (msg.type === 'clear') self._clearPlayback();
            else if (msg.type === 'error') self.onError(msg.message || 'Voice error');
            else if (msg.type === 'ended') self._ended = true;
        };
        ws.onclose = function () {
            self._ws = null;
            self._finish();
        };
        ws.onerror = function () {
            if (self.status === 'connecting') self.onError('Could not reach the voice service.');
        };
        this._volTimer = setInterval(function () { self._emitVolume(); }, 60);
    };

    TYJVoiceClient.prototype._play = function (buf) {
        var ctx = this._playCtx;
        var pcm = new Int16Array(buf);
        if (!pcm.length) return;
        var audio = ctx.createBuffer(1, pcm.length, 24000);
        var ch = audio.getChannelData(0);
        for (var i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
        var src = ctx.createBufferSource();
        src.buffer = audio;
        src.connect(this._analyser);
        var at = Math.max(ctx.currentTime + 0.02, this._nextTime);
        src.start(at);
        this._nextTime = at + audio.duration;
        var self = this;
        this._sources.push(src);
        src.onended = function () {
            var k = self._sources.indexOf(src);
            if (k >= 0) self._sources.splice(k, 1);
        };
    };

    /** Barge-in: the caller interrupted, drop everything queued. */
    TYJVoiceClient.prototype._clearPlayback = function () {
        this._sources.forEach(function (s) { try { s.stop(); } catch (e) { } });
        this._sources = [];
        this._nextTime = 0;
    };

    TYJVoiceClient.prototype._emitVolume = function () {
        var out = 0;
        if (this._analyser) {
            var data = new Float32Array(this._analyser.fftSize);
            this._analyser.getFloatTimeDomainData(data);
            var sum = 0;
            for (var i = 0; i < data.length; i++) sum += data[i] * data[i];
            out = Math.sqrt(sum / data.length);
        }
        try { this.onVolume(Math.min(1, Math.max(out, this._micLevel) * 4)); } catch (e) { }
    };

    TYJVoiceClient.prototype.setMuted = function (muted) {
        this.muted = !!muted || this.textOnly;
    };

    TYJVoiceClient.prototype.sendText = function (text) {
        if (this._ws && this._ws.readyState === 1 && String(text || '').trim()) {
            this._ws.send(JSON.stringify({ type: 'text', text: String(text) }));
        }
    };

    TYJVoiceClient.prototype.stop = function () {
        if (this._ws && this._ws.readyState === 1) {
            try { this._ws.send(JSON.stringify({ type: 'stop' })); } catch (e) { }
            this._ws.close();
        } else {
            this._finish();
        }
        this._clearPlayback();
    };

    TYJVoiceClient.prototype._fail = function (message) {
        try { this.onError(message); } catch (e) { }
        this._finish();
    };

    TYJVoiceClient.prototype._finish = function () {
        var self = this;
        if (this._volTimer) { clearInterval(this._volTimer); this._volTimer = null; }
        if (this._node) { try { this._node.disconnect(); } catch (e) { } this._node = null; }
        if (this._mic) { this._mic.getTracks().forEach(function (t) { t.stop(); }); this._mic = null; }
        if (this._capCtx) { try { this._capCtx.close(); } catch (e) { } this._capCtx = null; }
        this._micLevel = 0;
        // Let the goodbye finish playing before reporting the call as over.
        var remaining = this._playCtx ? Math.max(0, this._nextTime - this._playCtx.currentTime) : 0;
        setTimeout(function () {
            self._sources = [];
            self._nextTime = 0;
            try { self.onVolume(0); } catch (e) { }
            self._setStatus('disconnected');
        }, Math.min(remaining, 15) * 1000);
    };

    global.TYJVoiceClient = TYJVoiceClient;
})(typeof window !== 'undefined' ? window : this);
