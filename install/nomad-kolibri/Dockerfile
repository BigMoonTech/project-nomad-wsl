FROM learningequality/kolibri:0.19.5@sha256:19810f674f1e94a4f925f4f45f8a45de1735310e83540361c4e8614eca34a9fe

ARG VERSION=dev
ARG VCS_REF
LABEL org.opencontainers.image.title="Kolibri for Project NOMAD" \
      org.opencontainers.image.source="https://github.com/BigMoonTech/project-nomad-wsl" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.licenses="MIT"

# Keep the official Python runtime, entrypoint, permissions and content servers.
# Only backport the missing translation method in the stable frontend bundle.
COPY patch_frontend.py /tmp/patch_frontend.py
RUN python /tmp/patch_frontend.py && rm /tmp/patch_frontend.py
