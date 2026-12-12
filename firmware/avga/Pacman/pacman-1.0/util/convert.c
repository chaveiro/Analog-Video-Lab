/* Albert Seward (alse7905@student.uu.se)
 * Thu Feb 10 18:11:50 CET 2005
 * 
 * Warning: This file is an ugly hack!
 * 
 */ 
	       
#include <time.h>
#include <stdio.h>
#include <png.h>
#include <stdlib.h>

#define PNG_BYTES_TO_CHECK 8

#define ROWS 6

char *read_png_file(char *file_name) {
	
	FILE *fp;
	char buf[PNG_BYTES_TO_CHECK];
	png_structp png_ptr;
	png_infop info_ptr;
	char *pgm_bitmap, *ptr;
	png_bytep *row_pointers;
	int row, col, i, j;
	
	
	fp = fopen(file_name, "rb");
	if(fp == NULL) {
		fprintf(stderr, "Unable to open %s\n", file_name);
		return NULL;
	}
	
	if(fread(buf, 1, PNG_BYTES_TO_CHECK, fp) != PNG_BYTES_TO_CHECK) {				
		fprintf(stderr, "Unable to read file %s\n", file_name);
		fclose(fp);
		return NULL;
	}
	
	if(png_sig_cmp(buf, (png_size_t)0, PNG_BYTES_TO_CHECK)) {
		fprintf(stderr, "%s is not a png file!\n", file_name);
		fclose(fp);
		return NULL;
	}
	
	png_ptr = png_create_read_struct(PNG_LIBPNG_VER_STRING, NULL, NULL, NULL);
	if(png_ptr == NULL) {
		fprintf(stderr, "Internal error. %s:%i:png_create_read_struct()\n", __FILE__, __LINE__);
		fclose(fp);
		return NULL;
	}
	
	info_ptr = png_create_info_struct(png_ptr);
	if(info_ptr == NULL) {
		fprintf(stderr, "Internal error. %s:%i:png_create_info_struct()\n", __FILE__, __LINE__);
		fclose(fp);
		png_destroy_read_struct(&png_ptr, (png_infopp)NULL, (png_infopp)NULL);
		return NULL;
	}
	
	if (setjmp(png_jmpbuf(png_ptr))) {
		png_destroy_read_struct(&png_ptr, &info_ptr, (png_infopp)NULL);
		fclose(fp);
		fprintf(stderr, "Problem reading %s\n", file_name);
		return NULL;
	}
	
	
	png_init_io(png_ptr, fp);
	
	png_set_sig_bytes(png_ptr, PNG_BYTES_TO_CHECK);
	
	png_set_user_limits(png_ptr, 256, 512);
       
	png_read_png(png_ptr, info_ptr, PNG_TRANSFORM_EXPAND, NULL);
		
	row_pointers = png_get_rows(png_ptr, info_ptr);

	pgm_bitmap = (char *)malloc(16*8*40);
	
	ptr = pgm_bitmap;
	
	// A true ugly hack :)
	for(row = 0; row < ROWS; row++) {
		for(col = 0; col < 16; col++) {		
			for(j = 0; j < 10; j++) {
				for(i = 0; i < 4; i++) {
					*(ptr++) = (row_pointers[1+j+row*11][3+(col*3*9)+i*6+2] > 80 ? 16 : 0) |
						(row_pointers[1+j+row*11][3+(col*3*9)+i*6+1] > 80 ? 32 : 0) |
						(row_pointers[1+j+row*11][3+(col*3*9)+i*6+0] > 80 ? 64 : 0) |
						(row_pointers[1+j+row*11][3+(col*3*9)+i*6+5] > 80 ? 1  : 0) |
						(row_pointers[1+j+row*11][3+(col*3*9)+i*6+4] > 80 ? 2  : 0) |
						(row_pointers[1+j+row*11][3+(col*3*9)+i*6+3] > 80 ? 4  : 0);
				
				} 
			}
		}
	}
	
	png_destroy_read_struct(&png_ptr, &info_ptr, (png_infopp)NULL);
	
	/* close the file */
	fclose(fp);
	
	return pgm_bitmap;
}



int main(int argc, char **argv) {
	
	int i, j, row, col;
	char *pgm_bitmap;
	time_t c_time;
	FILE *dest;
	
	if(argc != 3) {
		fprintf(stderr, "Usage: %s input.png output.h\n", argv[0]);
		return 1;
	}
	
	
	dest = fopen(argv[2], "w+");
	if(dest == NULL) {
		fprintf(stderr, "Unable to open/create %s\n", argv[2]);
		exit(1);
	}
	
	c_time = time(NULL);
	pgm_bitmap = read_png_file(argv[1]);	
	fprintf(dest, "/* Automaticly generated from %s\n", argv[1]);
	fprintf(dest, " * All changes will be lost.\n");
	fprintf(dest, " * %s *\n", asctime(localtime(&c_time)));
	fprintf(dest, " * Copyright and license same as %s\n", argv[1]);
	fprintf(dest, " * Albert Seward (alse7905@student.uu.se)\n*/\n\n");
	fprintf(dest, "#define GRAPHICS { \\\n");
	
	for(row = 0; row < ROWS; row++) {
		for(col = 0; col < 16; col++) {
			fprintf(dest, "/* ROW: %i COL: %i */ \\\n", row, col);
			for(i = 0; i < 10; i++) {
				for(j = 0; j < 4; j++) {
					fprintf(dest, "0x%.2x, ", *(pgm_bitmap++));
				}
				fprintf(dest, "\\\n");
			}
			fprintf(dest, "\\\n");
		}
	}
	
	fprintf(dest, "}\n");
	
	fclose(dest);
	
	return 0;	
}
