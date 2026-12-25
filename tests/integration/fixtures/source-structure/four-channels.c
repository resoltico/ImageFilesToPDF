#include <stdio.h>
#include <jpeglib.h>
#include <tiffio.h>

static void jpeg_file(const char *name, J_COLOR_SPACE space) {
    struct jpeg_error_mgr failure;
    struct jpeg_compress_struct c;
    FILE *file = fopen(name, "wb");
    c.err = jpeg_std_error(&failure);
    jpeg_create_compress(&c);
    jpeg_stdio_dest(&c, file);
    c.image_width = 32; c.image_height = 16; c.input_components = 4; c.in_color_space = JCS_CMYK;
    jpeg_set_defaults(&c); jpeg_set_colorspace(&c, space); jpeg_set_quality(&c, 100, TRUE);
    jpeg_start_compress(&c, TRUE);
    unsigned char bytes[32 * 4];
    for (int x=0; x<32; ++x) {
        bytes[4*x] = 255; bytes[4*x+1] = x<16 ? 0 : 255;
        bytes[4*x+2] = x<16 ? 0 : 255; bytes[4*x+3] = x<16 ? 255 : 0;
    }
    JSAMPROW row = bytes;
    while (c.next_scanline < c.image_height) jpeg_write_scanlines(&c, &row, 1);
    jpeg_finish_compress(&c); jpeg_destroy_compress(&c); fclose(file);
}

static void tiff_alpha(const char *name, int depth, int associated) {
    TIFF *t = TIFFOpen(name, "w");
    TIFFSetField(t, TIFFTAG_IMAGEWIDTH, 3); TIFFSetField(t, TIFFTAG_IMAGELENGTH, 1);
    TIFFSetField(t, TIFFTAG_SAMPLESPERPIXEL, 4); TIFFSetField(t, TIFFTAG_BITSPERSAMPLE, depth);
    TIFFSetField(t, TIFFTAG_PLANARCONFIG, PLANARCONFIG_CONTIG); TIFFSetField(t, TIFFTAG_PHOTOMETRIC, PHOTOMETRIC_RGB);
    uint16_t extra = associated ? EXTRASAMPLE_ASSOCALPHA : EXTRASAMPLE_UNASSALPHA;
    TIFFSetField(t, TIFFTAG_EXTRASAMPLES, 1, &extra);
    unsigned char row[] = { 0, 0, 0, 0, 128, 0, 0, 128, 255, 0, 0, 255 };
    if (!associated) row[4] = 255;
    uint16_t row16[] = {0, 0, 0, 0, 32768, 0, 0, 32768, 65535, 0, 0, 65535};
    if (!associated) row16[4] = 65535;
    TIFFWriteScanline(t, depth == 8 ? (void*)row : (void*)row16, 0, 0); TIFFClose(t);
}

int main(void) {
    jpeg_file("cmyk.jpg", JCS_CMYK); jpeg_file("ycck.jpg", JCS_YCCK);
    tiff_alpha("associated8.tiff", 8, 1); tiff_alpha("straight8.tiff", 8, 0);
    tiff_alpha("associated16.tiff", 16, 1); tiff_alpha("straight16.tiff", 16, 0);
    return 0;
}
