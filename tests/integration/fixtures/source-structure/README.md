# Source structure fixtures

The JPEGs are synthetic. Run `python3 generate-jpeg.py` from this folder to
recreate them with libjpeg-turbo's `cjpeg`. The generator requires `-arithmetic`,
`-precision 12` and `-lossless` support. The tests use the resulting data files,
so their encoder is only needed to regenerate the corpus.

`animated.avif` is the synthetic 64 × 64 three-frame fixture from the ownership
field test, encoded by ffmpeg's `testsrc` and libaom-av1. `still.heic` is the
field corpus's synthetic base gradient encoded with `heif-enc -q 50`.
