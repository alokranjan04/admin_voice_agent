FROM python:3.11-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN useradd -m -u 1000 gateway && mkdir -p recordings && chown -R gateway /app
USER gateway
EXPOSE 8080
CMD ["python", "app.py"]
