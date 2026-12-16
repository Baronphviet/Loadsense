FROM mcr.microsoft.com/playwright/python:v1.49.1-noble
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends nodejs npm && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN npm install --no-save playwright@1.49.1
COPY app app
ENV PLAYWRIGHT_MODULE=/app/node_modules/playwright/index.mjs \
    AI_SERVICE_HOST=0.0.0.0 \
    AI_SERVICE_PORT=8000
EXPOSE 8000 18000
CMD ["sh", "-c", "uvicorn app.main:app --host ${AI_SERVICE_HOST} --port ${AI_SERVICE_PORT}"]
