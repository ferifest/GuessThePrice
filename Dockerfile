FROM python:3.13-slim
WORKDIR /opt/gtp
COPY requirements.txt .
RUN pip install -q --no-cache-dir -r requirements.txt && useradd --system gtp && install -d -o gtp -g gtp -m 0700 /var/lib/gtp
COPY *.py ./
COPY static ./static
ENV GTP_BIND=0.0.0.0:8000 GTP_DATA=/var/lib/gtp PYTHONUNBUFFERED=1
USER gtp
EXPOSE 8000
VOLUME /var/lib/gtp
CMD ["gunicorn", "-c", "gunicorn.conf.py", "app:app"]
