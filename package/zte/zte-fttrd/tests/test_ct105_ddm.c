/* SPDX-License-Identifier: GPL-2.0-only */
/* cc -std=gnu11 -Wall -Wextra -Werror test_ct105_ddm.c */
#include <assert.h>
#include <stdarg.h>
#include <sys/ioctl.h>

static int fake_ioctl(int fd, unsigned long request, ...);
#define ioctl fake_ioctl
#define main ddm_main
#include "../src/ct105_ddm.c"
#undef main
#undef ioctl

static int count, ret, fill;

static int fake_ioctl(int fd, unsigned long request, ...)
{
	struct i2c_rdwr_ioctl_data *d;
	va_list ap;

	assert(fd == 42 && request == I2C_RDWR);
	va_start(ap, request);
	d = va_arg(ap, struct i2c_rdwr_ioctl_data *);
	va_end(ap);
	assert(d->nmsgs == 2);
	assert(d->msgs[0].addr == 0x60 && d->msgs[1].addr == 0x60);
	assert(d->msgs[0].len == 1 && d->msgs[1].len == 1);
	assert(!d->msgs[0].flags && d->msgs[1].flags == I2C_M_RD);
	assert(d->msgs[0].buf[0] == 0x2e + count && count < 8);
	d->msgs[1].buf[0] = fill < 0 ? count : fill;
	count++;
	errno = ENXIO;
	return ret;
}

int main(void)
{
	uint16_t raw[4];
	char *bad[] = { "ddm", "/dev/i2c-1/other", NULL };

	assert(ddm_main(2, bad) == 2);
	assert(!ct105_adapter(-1));
	ret = 2;
	fill = -1;
	assert(!sample(42, raw) && count == 8);
	assert(raw[0] == 1 && raw[1] == 0x203);
	assert(raw[2] == 0x405 && raw[3] == 0x607);
	for (fill = 0; fill <= 255; fill += 255) {
		count = 0;
		assert(sample(42, raw) == -EIO);
	}
	for (ret = -1; ret <= 1; ret++) {
		count = 0;
		assert(sample(42, raw) == (ret < 0 ? -ENXIO : -EIO));
		assert(count == 1);
	}
	return 0;
}
