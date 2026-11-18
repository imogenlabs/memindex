# The stock Alpine Postgres with the pgvector extension added. It stays on the
# same base as before on purpose: the data folder's text ordering comes from the
# C library, so moving to a Debian image would change it under existing indexes.
# Pinned to the exact image the hosted box runs (17.11), so this adds pgvector and changes nothing else.
FROM postgres:17-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24

ARG PGVECTOR_VERSION=v0.8.7
RUN apk add --no-cache --virtual .pgvector-build git build-base \
 && git clone --branch "${PGVECTOR_VERSION}" --depth 1 https://github.com/pgvector/pgvector.git /tmp/pgvector \
 && make -C /tmp/pgvector OPTFLAGS="" with_llvm=no \
 && make -C /tmp/pgvector install with_llvm=no \
 && rm -rf /tmp/pgvector \
 && apk del .pgvector-build
