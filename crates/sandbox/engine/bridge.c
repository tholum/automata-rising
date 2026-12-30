// QuickJS-NG reactor. No WASI capabilities are linked by the host.
#include "quickjs.h"
#include <stdint.h>
#include <string.h>

#define EXPORT(name) __attribute__((export_name(name)))
__attribute__((import_module("ar"), import_name("write")))
extern void output(int channel, const char *bytes, size_t len);

static JSContext *ctx;
static JSValue dispatch, think;
static uint64_t rng;
static uint8_t input[524288 + 1];

static int random_bytes(void *opaque, uint8_t *buf, size_t n) {
    for (size_t i = 0; i < n; i++) {
        rng ^= rng << 13;
        rng ^= rng >> 7;
        rng ^= rng << 17;
        buf[i] = rng >> 56;
    }
    return 0;
}
static int64_t frozen(void *opaque) { return 0; }
static int utc(void *opaque, int64_t ms) { return 0; }

static void send(int channel, JSValueConst value) {
    size_t len;
    const char *s = JS_ToCStringLen(ctx, &len, value);
    if (s) {
        // Copy in the guest before crossing the host boundary. Volatile
        // prevents the compiler folding the per-byte metering into a bulk op.
        static volatile char staging[2048];
        size_t cap = channel == 0 ? 512 : channel == 1 ? 2048 : 1024;
        size_t count = len < cap ? len : cap;
        for (size_t i = 0; i < count; ++i) staging[i] = s[i];
        if (channel != 1 || len <= cap)
            output(channel, (const char *)staging, count);
        JS_FreeCString(ctx, s);
    }
}
static JSValue write_js(JSContext *c, JSValueConst self, int argc, JSValueConst *argv) {
    if (argc >= 2 && JS_IsString(argv[1]))
        send(JS_ToBool(c, argv[0]) ? 1 : 0, argv[1]);
    return JS_UNDEFINED;
}
static int fail(void) {
    JSValue e = JS_GetException(ctx);
    send(2, e);
    if (JS_IsObject(e)) {
        JSValue stack = JS_GetPropertyStr(ctx, e, "stack");
        if (JS_IsString(stack)) send(2, stack);
        JS_FreeValue(ctx, stack);
    }
    JS_FreeValue(ctx, e);
    return -1;
}

EXPORT("buffer") uint8_t *buffer(void) { return input; }

EXPORT("init") int init(uint64_t seed, int n) {
    rng = seed ? seed : 1;
    JSRuntimeOptions opt = { .version = JS_RUNTIME_OPTIONS_VERSION,
        .random_bytes = random_bytes, .realtime_clock = frozen,
        .monotonic_clock = frozen, .timezone_offset = utc };
    JSRuntime *rt = JS_NewRuntime3(&opt);
    if (!rt) return -1;
    JS_SetMaxStackSize(rt, 192 * 1024);
    ctx = JS_NewContext(rt);
    if (!ctx) return -1;
    input[n] = 0;
    JSValue setup = JS_Eval(ctx, (char *)input, n, "sdk.js", JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(setup)) return fail();
    JSValue writer = JS_NewCFunction(ctx, write_js, "write", 2);
    dispatch = JS_Call(ctx, setup, JS_UNDEFINED, 1, &writer);
    JS_FreeValue(ctx, setup);
    JS_FreeValue(ctx, writer);
    return JS_IsException(dispatch) ? fail() : 0;
}

EXPORT("load") int load(int n) {
    input[n] = 0;
    JSValue value = JS_Eval(ctx, (char *)input, n, "bot.js", JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(value)) return fail();
    JS_FreeValue(ctx, value);
    think = JS_Eval(ctx, "think", 5, "bot.js", JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(think)) return fail();
    if (!JS_IsFunction(ctx, think)) {
        JS_ThrowTypeError(ctx, "expected function think(g)");
        return fail();
    }
    return 0;
}

EXPORT("step") int step(int bytes, int extra) {
    JSValue args[3] = { think, JS_NewArrayBufferCopy(ctx, input, bytes), JS_UNDEFINED };
    if (JS_IsException(args[1])) return fail();
    if (extra) {
        args[2] = JS_NewStringLen(ctx, (char *)input + bytes, extra);
        if (JS_IsException(args[2])) return fail();
    }
    JSValue value = JS_Call(ctx, dispatch, JS_UNDEFINED, 3, args);
    JS_FreeValue(ctx, args[1]);
    JS_FreeValue(ctx, args[2]);
    if (JS_IsException(value)) return fail();
    JS_FreeValue(ctx, value);
    return 0;
}
