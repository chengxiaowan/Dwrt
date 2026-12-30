/* SPDX-License-Identifier: GPL-2.0-only */
/* Single raw sample on a dedicated CT105 RAM DT. No reset or calibration. */
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <unistd.h>

#include "ux3326_read.h"

static int sample(int fd, uint16_t raw[4])
{
	bool zero = true, ones = true;

	for (int i = 0; i < 4; i++) {
		int rc = ux3326_read_be16(fd, 0x2e + 2 * i, &raw[i]);

		if (rc)
			return rc;
		zero &= raw[i] == 0;
		ones &= raw[i] == UINT16_MAX;
	}
	return zero || ones ? -EIO : 0;
}

/* Match the opened adapter, independent of Linux bus numbering. */
static bool ct105_adapter(int fd)
{
	char path[128], node[PATH_MAX];
	struct stat st;

	if (fstat(fd, &st) || !S_ISCHR(st.st_mode) || major(st.st_rdev) != 89)
		return false;
	snprintf(path, sizeof(path), "/sys/dev/char/89:%u/device/of_node",
		 minor(st.st_rdev));
	if (!realpath(path, node) ||
	    strcmp(node, "/sys/firmware/devicetree/base/soc/i2c@14f04000"))
		return false;
	return access("/sys/firmware/devicetree/base/soc/i2c@14f04000/zte,ct105-ddm",
		      F_OK) == 0;
}

int main(int argc, char **argv)
{
	uint16_t raw[4];
	int fd, rc;

	if (argc != 2 || strncmp(argv[1], "/dev/i2c-", 9) ||
	    !argv[1][9] || argv[1][9 + strspn(argv[1] + 9, "0123456789")]) {
		fprintf(stderr, "Usage: g7615-ct105-ddm /dev/i2c-N\n");
		return 2;
	}
	fd = open(argv[1], O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
	if (fd < 0) {
		perror(argv[1]);
		return 1;
	}
	if (!ct105_adapter(fd)) {
		fprintf(stderr, "Expected CT105 DDM adapter at 14f04000\n");
		close(fd);
		return 1;
	}
	/* Refuse an address already claimed by a bound kernel client. */
	if (ioctl(fd, I2C_SLAVE, UX3326_I2C_ADDR) < 0) {
		perror("I2C_SLAVE");
		close(fd);
		return 1;
	}
	rc = sample(fd, raw);
	close(fd);
	if (rc) {
		fprintf(stderr, "UX3326 read: %s\n", strerror(-rc));
		return 1;
	}
	printf("raw temperature=%04x supply=%04x bias=%04x power=%04x\n",
	       raw[0], raw[1], raw[2], raw[3]);
	return 0;
}
