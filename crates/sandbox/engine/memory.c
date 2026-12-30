// wasi-libc uses a single memory.copy / memory.fill for arbitrarily large
// buffers, even with -mno-bulk-memory. Wasmtime charges by byte but checks
// for a yield AFTER the operation. Use short loops with fuel checks instead.
// Wasm permits unaligned integer access; this type also permits aliasing.
#include <stdint.h>
#include <stddef.h>
typedef uint64_t word __attribute__((aligned(1), may_alias));
#define COPY_AT(i) (*(word *)(d + (i)) = *(const word *)(s + (i)))
#define PLAIN __attribute__((no_builtin("memmove","memcpy","memset")))

PLAIN void *memmove(void *dest, const void *source, size_t n) {
    unsigned char *d = dest;
    const unsigned char *s = source;
    if ((uintptr_t)d <= (uintptr_t)s || (uintptr_t)d - (uintptr_t)s >= n) {
        while (n >= 32) {
            COPY_AT(0); COPY_AT(8); COPY_AT(16); COPY_AT(24);
            d += 32; s += 32; n -= 32;
        }
        for (size_t i = 0; i < n; ++i) d[i] = s[i];
    } else {
        while (n >= 32) {
            n -= 32;
            COPY_AT(n+24); COPY_AT(n+16); COPY_AT(n+8); COPY_AT(n);
        }
        while (n) { --n; d[n] = s[n]; }
    }
    return dest;
}

PLAIN void *memcpy(void *d, const void *s, size_t n) {
    return memmove(d, s, n);
}

PLAIN void *memset(void *dest, int c, size_t n) {
    unsigned char *d = dest;
    uint64_t w = (unsigned char)c * UINT64_C(0x0101010101010101);
    while (n >= 32) {
        *(word *)d = w; *(word *)(d + 8) = w;
        *(word *)(d + 16) = w; *(word *)(d + 24) = w;
        d += 32; n -= 32;
    }
    for (size_t i = 0; i < n; ++i) d[i] = c;
    return dest;
}
