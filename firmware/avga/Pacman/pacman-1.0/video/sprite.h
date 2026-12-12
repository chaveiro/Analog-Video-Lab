/*
 *  Albert Seward Copyright (C) 2005
 *  All Rights Reserved. Proprietary.
 *  alse7905@student.uu.se
 * 
 * Simple sprite support for Mode 0
 * 
 */ 

#ifndef _SPRITE_H_
#define _SPRITE_H_

/* Some fast math */
#define DIV10(x)  ((x)/10) // ((uint8_t)(((x)*205) >>11))
#define DIV8(x)   ((x)/8)
#define MOD10(x)  ((x)-(DIV10(x)*10))
#define MOD2(x)   ((x)&1)
#define MOD4(x)   ((x) % 4)
#define MOD8(x)   ((x) - (DIV8(x)*8))        //  ((x)&7)
#define ODD(x)    MOD2(x)

#define SPRITE_COUNT 5

/*
 *  
 */ 
void sprite_init(void);
void sprite_clear(void);
void sprite_put(uint8_t id, uint8_t x, uint8_t y, uint8_t sprite);
	

#endif /* !_SPRITE_H_ */
