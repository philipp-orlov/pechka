// A wider test of bun:ffi than libc gives: every type there and back, more arguments than registers, and callbacks.
// Built and run by hand: tests/ffi/run.sh path/to/pechka
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#define ID(T, name) T id_##name(T x) { return x; }
ID(char, char)
ID(int8_t, i8)
ID(uint8_t, u8)
ID(int16_t, i16)
ID(uint16_t, u16)
ID(int32_t, i32)
ID(uint32_t, u32)
ID(int64_t, i64)
ID(uint64_t, u64)
ID(float, f32)
ID(double, f64)
ID(bool, bool)
ID(void*, ptr)
ID(const char*, cstring)

// What the caller left in the whole register for a narrow argument.
uint64_t raw(uint64_t x) { return x; }
void nothing(void) {}

// More integers than the 8 (arm64) or 6 (x86-64) registers: the rest are on the stack.
int64_t sum12(int64_t a, int64_t b, int64_t c, int64_t d, int64_t e, int64_t f, int64_t g, int64_t h, int64_t i, int64_t j,
              int64_t k, int64_t l)
{
    return a + 2 * b + 3 * c + 4 * d + 5 * e + 6 * f + 7 * g + 8 * h + 9 * i + 10 * j + 11 * k + 12 * l;
}
// More floating-point values than the 8 vector registers.
double dsum12(double a, double b, double c, double d, double e, double f, double g, double h, double i, double j, double k,
              double l)
{
    return a + 2 * b + 3 * c + 4 * d + 5 * e + 6 * f + 7 * g + 8 * h + 9 * i + 10 * j + 11 * k + 12 * l;
}
float fsum12(float a, float b, float c, float d, float e, float f, float g, float h, float i, float j, float k, float l)
{
    return a + 2 * b + 3 * c + 4 * d + 5 * e + 6 * f + 7 * g + 8 * h + 9 * i + 10 * j + 11 * k + 12 * l;
}
// Both kinds past their registers, narrow ones on the stack (Apple arm64 packs those).
double mixed24(int8_t a, double b, uint16_t c, float d, int32_t e, double f, int64_t g, float h, uint8_t i, double j,
               int16_t k, float l, uint32_t m, double n, int64_t o, float p, int8_t q, double r, int16_t s, float t,
               int32_t u, double v, bool w, float x)
{
    return a + 2 * b + 3 * c + 4 * d + 5 * e + 6 * f + 7 * (double)g + 8 * h + 9 * i + 10 * j + 11 * k + 12 * l + 13 * (double)m +
           14 * n + 15 * (double)o + 16 * p + 17 * q + 18 * r + 19 * s + 20 * t + 21 * u + 22 * v + 23 * w + 24 * x;
}

// Callbacks.
int32_t call_i32(int32_t (*f)(int32_t), int32_t x) { return f(x); }
int64_t call_i64(int64_t (*f)(int64_t), int64_t x) { return f(x); }
uint64_t call_u64(uint64_t (*f)(uint64_t), uint64_t x) { return f(x); }
double call_f64(double (*f)(double, double), double x, double y) { return f(x, y); }
float call_f32(float (*f)(float, float), float x, float y) { return f(x, y); }
bool call_bool(bool (*f)(bool), bool x) { return f(x); }
void call_void(void (*f)(void)) { f(); }
void* call_ptr(void* (*f)(void*), void* x) { return f(x); }
uint64_t call_cstring(uint64_t (*f)(const char*), const char* s) { return f(s); }
int8_t call_i8(int8_t (*f)(int8_t, uint8_t, int16_t, uint16_t, char), int8_t a, uint8_t b, int16_t c, uint16_t d, char e)
{
    return f(a, b, c, d, e);
}
double call_mixed24(double (*f)(int8_t, double, uint16_t, float, int32_t, double, int64_t, float, uint8_t, double, int16_t,
                                float, uint32_t, double, int64_t, float, int8_t, double, int16_t, float, int32_t, double,
                                bool, float))
{
    return f(-1, 2.5, 3, 4.5f, -5, 6.5, -7, 8.5f, 9, 10.5, -11, 12.5f, 13, 14.5, -15, 16.5f, -17, 18.5, -19, 20.5f, -21, 22.5,
             true, 24.5f);
}
int32_t call_twice(int32_t (*f)(int32_t), int32_t (*g)(int32_t), int32_t x) { return f(g(x)); }

// A callback from a thread that is not the one JavaScript runs on.
struct job
{
    void (*f)(int32_t, double);
    int32_t n;
};
static void* run_job(void* p)
{
    struct job* j = p;
    for (int32_t i = 0; i < j->n; i++)
        j->f(i, i * 0.5);
    return 0;
}
void call_on_thread(void (*f)(int32_t, double), int32_t n)
{
    static struct job j;
    pthread_t t;
    j.f = f;
    j.n = n;
    pthread_create(&t, 0, run_job, &j);
    pthread_detach(t);
}

static const char* text = "torture";
const char* get_text(void) { return text; }
void fill(uint8_t* p, uint64_t n, uint8_t v) { memset(p, v, n); }
uint64_t take_len(const uint8_t* p, uint64_t n)
{
    uint64_t s = 0;
    for (uint64_t i = 0; i < n; i++)
        s += p[i];
    return s * 1000 + n;
}
// A deallocator for toArrayBuffer: it counts its calls and keeps the context it was given.
static int freed;
static void* freed_context;
void on_free(void* bytes, void* context)
{
    (void)bytes;
    freed++;
    freed_context = context;
}
int get_freed(void) { return freed; }
void* get_freed_context(void) { return freed_context; }
