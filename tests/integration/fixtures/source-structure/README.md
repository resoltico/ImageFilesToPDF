# Source structure fixtures

The JPEGs are synthetic. Run `python3 generate-jpeg.py` from this folder to
recreate them with libjpeg-turbo's `cjpeg`. The generator requires `-arithmetic`,
`-precision 12` and `-lossless` support. The tests use the resulting data files,
so their encoder is only needed to regenerate the corpus.

`animated.avif` has three synthetic 64 × 64 frames encoded with FFmpeg's
`testsrc` and libaom-av1. `still.heic` is a synthetic gradient encoded with
`heif-enc -q 50`.

## Primary AVIF color declarations

`primary-nclx-sdr.avif` and `primary-nclx-pq.avif` are synthetic 32 × 24 black
stills. Generate an RGB PNG with `vips black neutral.png 32 24 --bands=3`
and encode it with `heif-enc` from libheif 1.23.7:

```sh
heif-enc -A --colour_primaries 1 --transfer_characteristic 13 --matrix_coefficients 1 -o primary-nclx-sdr.avif neutral.png
heif-enc -A --colour_primaries 9 --transfer_characteristic 16 --matrix_coefficients 9 -o primary-nclx-pq.avif neutral.png
```

`heif-info -d` lists primary item 1 and its association to property 2, the
NCLX `colr` property. Both declare full range. The SDR file should retain
decoder-dependent treatment, with black samples and no assigned sRGB tag.
The PQ file should be refused in inspection. These declarations do not
establish any general AVIF color conversion.

For `primary-nclx-unspecified.avif`, use the same black input with primaries,
transfer and matrix all set to `2`. For `primary-icc-only.avif`, attach the
repository's CC0 sRGB profile to the synthetic quadrant PNG before encoding.
For `primary-color-conflict.avif`, encode that ICC input with
`--enable-two-colr-boxes --colour_primaries 9 --transfer_characteristic 13 --matrix_coefficients 1`.
`heif-info -d` independently shows which `colr` properties belong to the
primary item. The ICC-only and unspecified cases remain decoder-dependent;
the conflicting Rec. 2020 primaries and sRGB ICC must produce a refusal.

`container-rotation.avif` uses the same 80 × 60 synthetic quadrants as the
JPEG orientation oracle. Encode them with
`heif-enc -A -q 100 --color-profile 709 --rotate-cw 90 -o container-rotation.avif quadrants.png`.
Set a contrary EXIF mirror with
`exiftool -overwrite_original '-Orientation#=2' container-rotation.avif`.
`heif-info -d` independently lists the 90-degree clockwise container rotation
and ExifTool reports a horizontal EXIF mirror. The output must be 60 × 80
with the container rotation alone.

## JPEG separations and TIFF alpha

`four-channels.c` generates the tiny CMYK and YCCK JPEGs and both 8- and
16-bit pairs of associated and straight-alpha TIFFs. Build it with
`cc four-channels.c $(pkg-config --cflags --libs libjpeg libtiff-4) -o four-channels`
and run it in a scratch directory. The JPEGs are inverted Adobe separations
with a red patch and a K-only patch; the TIFFs have transparent, half-red
and opaque-red samples. The alpha tests compute expected samples against an
independently chosen RGB matte.
