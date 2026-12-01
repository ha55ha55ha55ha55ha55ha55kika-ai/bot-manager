package com.kika.botmanager;

final class NodeBridge {
    static {
        System.loadLibrary("nodebridge"); // libnode.so подтянется сам как зависимость
    }

    private NodeBridge() {}

    /** Блокирует поток, пока Node работает. Node можно запустить только один раз за жизнь процесса. */
    static native int startNode(String[] args);
}
