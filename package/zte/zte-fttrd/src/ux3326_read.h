/* SPDX-License-Identifier: GPL-2.0-only */
#ifndef UX3326_READ_H
#define UX3326_READ_H

#include <errno.h>
#include <linux/i2c-dev.h>
#include <linux/i2c.h>
#include <sys/ioctl.h>

#include "zte_fttrd.h"

static inline int ux3326_i2c_read_reg(int fd, uint8_t reg, uint8_t *val)
{
	struct i2c_msg msgs[2] = {
		{ .addr = UX3326_I2C_ADDR, .flags = 0, .len = 1, .buf = &reg },
		{ .addr = UX3326_I2C_ADDR, .flags = I2C_M_RD, .len = 1, .buf = val },
	};
	struct i2c_rdwr_ioctl_data data = { .msgs = msgs, .nmsgs = 2 };

	int rc = ioctl(fd, I2C_RDWR, &data);

	if (rc < 0)
		return -errno;
	return rc == 2 ? 0 : -EIO;
}

static inline int ux3326_read_be16(int fd, uint8_t reg_hi, uint16_t *out)
{
	uint8_t hi = 0, lo = 0;
	int rc = ux3326_i2c_read_reg(fd, reg_hi, &hi);

	if (rc != 0)
		return rc;
	rc = ux3326_i2c_read_reg(fd, (uint8_t)(reg_hi + 1U), &lo);
	if (rc != 0)
		return rc;
	*out = ((uint16_t)hi << 8) | (uint16_t)lo;
	return 0;
}

#endif
