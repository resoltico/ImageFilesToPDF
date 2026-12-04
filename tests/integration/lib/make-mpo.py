#!/usr/bin/env python3
"""Write a synthetic two-primary-picture JPEG/MPO fixture for media tests."""

import argparse
from pathlib import Path
import struct
import subprocess
import tempfile


def jpeg(directory, name, rgb):
    image = directory / (name + ".ppm")
    encoded = directory / (name + ".jpg")
    image.write_bytes(b"P6\n40 40\n255\n" + bytes(rgb) * (40 * 40))
    subprocess.run(["vips", "copy", str(image), str(encoded)], check=True)
    data = encoded.read_bytes()
    if not data.startswith(b"\xff\xd8") or not data.endswith(b"\xff\xd9"):
        raise ValueError("The encoder did not return a complete JPEG.")
    return data


def multipicture(first, second):
    tiff_header = struct.pack(">2sHI", b"MM", 42, 8)
    fields = [
        struct.pack(">HHI4s", 0xB000, 7, 4, b"0100"),
        struct.pack(">HHII", 0xB001, 4, 1, 2),
    ]
    ifd_size = 2 + 3 * 12 + 4
    entries_offset = len(tiff_header) + ifd_size
    fields.append(struct.pack(">HHII", 0xB002, 7, 32, entries_offset))
    mp_index = struct.pack(">H", len(fields)) + b"".join(fields) + struct.pack(">I", 0)
    mp_prefix = b"MPF\0"
    jpeg_marker_bytes = 4
    tiff_start = 2 + jpeg_marker_bytes + len(mp_prefix)
    first_size = len(first) + jpeg_marker_bytes + len(mp_prefix) + entries_offset + 32
    entries = b"".join([
        struct.pack(">IIIHH", 0x20020002, first_size, 0, 0, 0),
        struct.pack(">IIIHH", 0x00020002, len(second), first_size - tiff_start, 0, 0),
    ])
    payload = mp_prefix + tiff_header + mp_index + entries
    segment = b"\xff\xe2" + struct.pack(">H", len(payload) + 2) + payload
    return first[:2] + segment + first[2:] + second


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new .jpg fixture path")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="iftp-mpo-") as work:
        directory = Path(work)
        data = multipicture(jpeg(directory, "red", (255, 0, 0)),
                            jpeg(directory, "blue", (0, 0, 255)))
    with args.output.open("xb") as output:
        output.write(data)


if __name__ == "__main__":
    main()
