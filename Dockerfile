FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY bank.py rail.py lab.py test_lab.py ./
USER 65532:65532
CMD ["python", "lab.py"]
