FROM mcr.microsoft.com/playwright/python:v1.49.1-noble
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends nodejs npm && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN npm install --no-save playwright@1.49.1
COPY app app
ENV PLAYWRIGHT_MODULE=/app/node_modules/playwright/index.mjs
EXPOSE 8000
CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8000"]
