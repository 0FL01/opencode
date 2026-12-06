// Test-only hook: take snapshots of a single, isolated offscreen Konsole window.
#include <QApplication>
#include <QPointer>
#include <QTimer>
#include <QWidget>
#include <QPixmap>
#include <cstdlib>
#include <dlfcn.h>

static QPointer<QWidget> window;

static void resize(int width, int height) {
    if (!window) {
        for (auto *w : QApplication::topLevelWidgets()) {
            if (w->isVisible() && (!window || w->width()*w->height() > window->width()*window->height()))
                window = w;
        }
    }
    if (window) window->setFixedSize(width, height);
}

extern "C" int _ZN12QApplication4execEv() {
    using Exec = int (*)();
    auto real = reinterpret_cast<Exec>(dlsym(RTLD_NEXT, "_ZN12QApplication4execEv"));
    QTimer::singleShot(100, []() { resize(1920, 1080); });
    QTimer::singleShot(2600, []() { resize(1200, 1500); });
    QTimer::singleShot(5000, []() { resize(1920, 1080); });
    const int delays[] = {2200, 4600, 7200};
    for (int i = 1; i <= 3; i++) QTimer::singleShot(delays[i-1], [i]() {
        if (window) window->grab().save(QString::fromLocal8Bit(std::getenv("OCUI_GRAB")) + QString::number(i) + ".png");
    });
    return real();
}
