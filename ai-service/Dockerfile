FROM mcr.microsoft.com/playwright/python:v1.62.0-noble
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates gnupg \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN npm install --no-save playwright@1.62.0
COPY app app
ENV PLAYWRIGHT_MODULE=/app/node_modules/playwright/index.mjs \
    AI_SERVICE_HOST=0.0.0.0 \
    AI_SERVICE_PORT=8000
EXPOSE 8000 18000
CMD ["sh", "-c", "uvicorn app.main:app --host ${AI_SERVICE_HOST} --port ${AI_SERVICE_PORT}"]
