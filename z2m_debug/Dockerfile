ARG BUILD_FROM
FROM ${BUILD_FROM}

RUN apk add --no-cache python3 py3-pip py3-aiohttp \
 && pip install --no-cache-dir --break-system-packages "paho-mqtt>=1.6,<3"

COPY run.sh /run.sh
COPY app /app
RUN chmod a+x /run.sh

CMD ["/run.sh"]
