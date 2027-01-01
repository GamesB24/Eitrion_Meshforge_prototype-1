# Ethri multiplayer server (Town Square rooms: 3 x 20 players by default).
# Build from the meshforge-proto folder:
#   docker build -f deploy/Dockerfile -t ethri-multiplayer .
# Original MIT code.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8080 \
    ETHRI_MP_SERVE_CLIENT=1 \
    ETHRI_MP_MAX_ROOMS=3 \
    ETHRI_MP_MAX_PLAYERS_PER_ROOM=20 \
    ETHRI_MP_TICK_HZ=20

WORKDIR /app

COPY deploy/requirements-multiplayer.txt /app/deploy/requirements-multiplayer.txt
RUN pip install --no-cache-dir -r /app/deploy/requirements-multiplayer.txt

COPY backend /app/backend
COPY frontend /app/frontend

RUN useradd --create-home --uid 10001 ethri && chown -R ethri:ethri /app
USER ethri

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import os,urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:' + os.environ.get('PORT', '8080') + '/healthz', timeout=4).status == 200 else 1)"

CMD ["python", "backend/multiplayer.py", "--host", "0.0.0.0"]
