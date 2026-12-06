"""Regenerate the synthetic JPEG fixtures using libjpeg-turbo's cjpeg."""

from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory


def main():
    directory = Path(__file__).resolve().parent
    samples = [(index * 67) % 256 for index in range(8 * 8 * 3)]
    with TemporaryDirectory() as temporary:
        rgb8 = Path(temporary) / "rgb8.ppm"
        rgb12 = Path(temporary) / "rgb12.ppm"
        rgb8.write_bytes(b"P6\n8 8\n255\n" + bytes(samples))
        rgb12.write_bytes(
            b"P6\n8 8\n4095\n" + b"".join(struct.pack(">H", sample * 16) for sample in samples)
        )
        for name, options, source in (
            ("baseline", (), rgb8),
            ("arithmetic", ("-arithmetic",), rgb8),
            ("lossless", ("-lossless", "1"), rgb8),
            ("twelve-bit", ("-precision", "12"), rgb12),
        ):
            subprocess.run(
                ["cjpeg", *options, "-outfile", directory / f"{name}.jpg", source],
                check=True,
            )


if __name__ == "__main__":
    main()
