# Source structure fixtures

The JPEGs are synthetic. Run `python3 generate-jpeg.py` from this folder to
recreate them with libjpeg-turbo's `cjpeg`. The generator requires `-arithmetic`,
`-precision 12` and `-lossless` support. The tests use the resulting data files,
so their encoder is only needed to regenerate the corpus.

`animated.avif` has three synthetic 64 × 64 frames encoded with FFmpeg's
`testsrc` and libaom-av1. `still.heic` is a synthetic gradient encoded with
`heif-enc -q 50`.
