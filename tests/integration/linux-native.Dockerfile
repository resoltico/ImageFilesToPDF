# syntax=docker/dockerfile:1
# The Node image digest is a multi-architecture index; pdfcpu is chosen per
# architecture by its own stage, each pinned by checksum.
FROM node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS base
RUN apt-get update && apt-get install -y --no-install-recommends \
    g++ meson pkg-config libexpat1-dev libglib2.0-dev libexif-dev libheif-dev \
    libjpeg-dev liblcms2-dev libpng-dev librsvg2-dev libtiff-dev libwebp-dev \
    libheif-plugin-x265 libheif-plugin-libde265 libheif-plugin-aomenc libheif-plugin-dav1d \
    qpdf poppler-utils python3 xz-utils git && rm -rf /var/lib/apt/lists/*

# Debian stable ships an older libvips. Build the exact floor with Debian's codecs.
ADD --checksum=sha256:a2eb91459bd12bbe25c5a76e186efb410f56291bec4b8939a40f80228c153464 \
    https://github.com/libvips/libvips/releases/download/v8.19.0/vips-8.19.0.tar.xz /tmp/vips.tar.xz
# Qualify the fixture with Debian's patched HEIF decoder from trixie-security.
ARG VIPS_LCMS=enabled
RUN pkg-config --print-errors --exists 'libheif >= 1.23.7' && \
    mkdir /tmp/vips && tar -xJf /tmp/vips.tar.xz -C /tmp/vips --strip-components=1 && \
    meson setup /tmp/vips/build /tmp/vips --libdir=lib \
    -Dexamples=false -Dman=false -Dpo=false -Dtests=false \
    -Dheif=enabled -Djpeg=enabled -Dlcms="$VIPS_LCMS" -Dpng=enabled -Drsvg=enabled -Dtiff=enabled -Dwebp=enabled && \
    meson compile -C /tmp/vips/build && meson install -C /tmp/vips/build && ldconfig && \
    rm -rf /tmp/vips /tmp/vips.tar.xz

FROM base AS pdfcpu-arm64
ADD --checksum=sha256:8625744a60b5f008183822e194a376ea920a3df67f283f8f1afb1677a36d0101 \
    https://github.com/pdfcpu/pdfcpu/releases/download/v0.16.4/pdfcpu_0.16.4_Linux_arm64.tar.xz /tmp/pdfcpu.tar.xz

FROM base AS pdfcpu-amd64
ADD --checksum=sha256:3271fdd66f4ec32f5a6282f85630f83b92e98d4db7e407cc0f56d9b543f63ecd \
    https://github.com/pdfcpu/pdfcpu/releases/download/v0.16.4/pdfcpu_0.16.4_Linux_x86_64.tar.xz /tmp/pdfcpu.tar.xz

FROM pdfcpu-${TARGETARCH}
RUN tar -xJf /tmp/pdfcpu.tar.xz -C /usr/local/bin --strip-components=1 --wildcards '*/pdfcpu' && rm /tmp/pdfcpu.tar.xz
