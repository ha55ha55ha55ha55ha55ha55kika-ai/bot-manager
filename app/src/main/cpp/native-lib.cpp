#include <jni.h>
#include <android/log.h>
#include <pthread.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
#include <vector>
#include "node.h"

// stdout/stderr Node -> logcat (тег NODE), чтобы можно было смотреть `adb logcat -s NODE`
static int pfd[2];
static pthread_t logThread;

static void* logLoop(void*) {
    char buf[1024];
    ssize_t n;
    while ((n = read(pfd[0], buf, sizeof(buf) - 1)) > 0) {
        if (buf[n - 1] == '\n') --n;
        buf[n] = 0;
        __android_log_write(ANDROID_LOG_INFO, "NODE", buf);
    }
    return nullptr;
}

static void redirectOutput() {
    setvbuf(stdout, nullptr, _IONBF, 0);
    setvbuf(stderr, nullptr, _IONBF, 0);
    pipe(pfd);
    dup2(pfd[1], 1);
    dup2(pfd[1], 2);
    pthread_create(&logThread, nullptr, logLoop, nullptr);
    pthread_detach(logThread);
}

extern "C" JNIEXPORT jint JNICALL
Java_com_kika_botmanager_NodeBridge_startNode(JNIEnv* env, jclass, jobjectArray arguments) {
    jsize argc = env->GetArrayLength(arguments);

    // Node требует, чтобы все аргументы лежали в одном непрерывном блоке памяти.
    size_t total = 0;
    for (jsize i = 0; i < argc; i++) {
        auto s = (jstring) env->GetObjectArrayElement(arguments, i);
        total += env->GetStringUTFLength(s) + 1;
        env->DeleteLocalRef(s);
    }
    char* block = (char*) calloc(total, 1);
    std::vector<char*> argv(argc + 1, nullptr);
    char* cur = block;
    for (jsize i = 0; i < argc; i++) {
        auto s = (jstring) env->GetObjectArrayElement(arguments, i);
        const char* c = env->GetStringUTFChars(s, nullptr);
        size_t len = strlen(c);
        memcpy(cur, c, len);
        argv[i] = cur;
        cur += len + 1;
        env->ReleaseStringUTFChars(s, c);
        env->DeleteLocalRef(s);
    }

    redirectOutput();
    return (jint) node::Start(argc, argv.data());
}
