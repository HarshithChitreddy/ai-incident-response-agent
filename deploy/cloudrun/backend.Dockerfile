# The backend with everything it needs baked in, because Cloud Run starts from the image
# alone: sample data, the trained severity model, the runbook index and its embedding model.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/app/data \
    MODEL_DIR=/app/app/ml/artifacts \
    CHROMA_PERSIST_DIR=/app/chroma_data

WORKDIR /app

COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app
COPY data ./data
RUN python -m app.ml.train && python -m app.rag.index

EXPOSE 8000
CMD ["sh", "-c", "python -m app.db.seed && exec uvicorn app.main:app --host 0.0.0.0 --port 8000"]
