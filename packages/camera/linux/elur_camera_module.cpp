// elur_camera_module.cpp — binding Linux nativo del módulo opcional "camera"
// (@elurjs/camera). Captura fotografías reales directamente desde V4L2
// (`/dev/video0..7` vía `<linux/videodev2.h>`, soportando MJPEG nativo y
// YUYV → RGB24 → JPEG vía GdkPixbuf sin requerir ffmpeg ni fswebcam).
// Ejecuta la captura en hilo worker y devuelve la respuesta en el hilo GTK
// mediante `g_idle_add` para no bloquear la UI.

#include "elur_modules.h"
#include <fcntl.h>
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <glib.h>
#include <linux/videodev2.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#include <algorithm>
#include <atomic>
#include <cstring>
#include <fstream>
#include <memory>
#include <string>
#include <thread>
#include <vector>

namespace {

using namespace elur::modules;

struct ReplyPayload {
  std::shared_ptr<std::atomic<bool>> alive;
  Reply reply;
  bool ok;
  std::string body;
};

gboolean dispatchReplyOnMain(gpointer data) {
  auto *p = static_cast<ReplyPayload *>(data);
  if (p->alive && p->alive->load() && p->reply) p->reply(p->ok, p->body);
  delete p;
  return G_SOURCE_REMOVE;
}

void postReply(std::shared_ptr<std::atomic<bool>> alive, Reply reply, bool ok, std::string body) {
  if (!alive || !alive->load()) return;
  auto *p = new ReplyPayload{std::move(alive), std::move(reply), ok, std::move(body)};
  g_idle_add(dispatchReplyOnMain, p);
}

std::string createSecureTempFile(const char *prefix, const char *ext, int &outFd) {
  const gchar *cacheBase = g_get_user_cache_dir();
  std::string dir = std::string(cacheBase ? cacheBase : "/tmp") + "/elur-media";
  g_mkdir_with_parents(dir.c_str(), 0700);
  std::string tmpl = dir + "/" + prefix + "XXXXXX" + ext;
  std::vector<char> buf(tmpl.begin(), tmpl.end());
  buf.push_back('\0');
  outFd = mkstemps(buf.data(), static_cast<int>(std::strlen(ext)));
  if (outFd >= 0) {
    fchmod(outFd, 0600);
    return std::string(buf.data());
  }
  return "";
}

int xioctl(int fd, unsigned long req, void *arg) {
  int r;
  do {
    r = ioctl(fd, req, arg);
  } while (r == -1 && errno == EINTR);
  return r;
}

std::string findV4l2CaptureDevice() {
  for (int i = 0; i < 8; i++) {
    std::string dev = "/dev/video" + std::to_string(i);
    int fd = open(dev.c_str(), O_RDWR | O_NONBLOCK);
    if (fd < 0) continue;
    v4l2_capability cap{};
    bool ok = (xioctl(fd, VIDIOC_QUERYCAP, &cap) == 0);
    close(fd);
    if (!ok) continue;
    uint32_t caps = (cap.capabilities & V4L2_CAP_DEVICE_CAPS)
                        ? cap.device_caps
                        : cap.capabilities;
    if ((caps & V4L2_CAP_VIDEO_CAPTURE) && (caps & V4L2_CAP_STREAMING)) {
      return dev;
    }
  }
  return "";
}

inline unsigned char clampByte(int v) {
  return static_cast<unsigned char>(v < 0 ? 0 : (v > 255 ? 255 : v));
}

bool yuyvToJpeg(const unsigned char *yuyv, int w, int h, int quality,
                std::vector<unsigned char> &jpegOut) {
  std::vector<unsigned char> rgb(static_cast<size_t>(w) * static_cast<size_t>(h) * 3);
  size_t totalPairs = (static_cast<size_t>(w) * static_cast<size_t>(h)) / 2;
  for (size_t i = 0; i < totalPairs; i++) {
    int y0 = yuyv[i * 4 + 0];
    int u  = yuyv[i * 4 + 1] - 128;
    int y1 = yuyv[i * 4 + 2];
    int v  = yuyv[i * 4 + 3] - 128;

    int c0 = y0 - 16;
    int c1 = y1 - 16;
    rgb[i * 6 + 0] = clampByte((298 * c0 + 409 * v + 128) >> 8);
    rgb[i * 6 + 1] = clampByte((298 * c0 - 100 * u - 208 * v + 128) >> 8);
    rgb[i * 6 + 2] = clampByte((298 * c0 + 516 * u + 128) >> 8);

    rgb[i * 6 + 3] = clampByte((298 * c1 + 409 * v + 128) >> 8);
    rgb[i * 6 + 4] = clampByte((298 * c1 - 100 * u - 208 * v + 128) >> 8);
    rgb[i * 6 + 5] = clampByte((298 * c1 + 516 * u + 128) >> 8);
  }

  GdkPixbuf *pb = gdk_pixbuf_new_from_data(
      rgb.data(), GDK_COLORSPACE_RGB, FALSE, 8, w, h, w * 3, nullptr, nullptr);
  if (!pb) return false;
  gchar *buf = nullptr;
  gsize bufLen = 0;
  std::string qStr = std::to_string(std::clamp(quality, 10, 100));
  gboolean saved = gdk_pixbuf_save_to_buffer(
      pb, &buf, &bufLen, "jpeg", nullptr, "quality", qStr.c_str(), nullptr);
  g_object_unref(pb);
  if (!saved || !buf || bufLen == 0) {
    g_free(buf);
    return false;
  }
  jpegOut.assign(reinterpret_cast<unsigned char *>(buf),
                 reinterpret_cast<unsigned char *>(buf) + bufLen);
  g_free(buf);
  return true;
}

bool captureV4l2Jpeg(const std::string &devPath, int quality,
                     std::vector<unsigned char> &jpegOut, int &outW, int &outH) {
  int fd = open(devPath.c_str(), O_RDWR);
  if (fd < 0) return false;

  v4l2_format fmt{};
  fmt.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
  fmt.fmt.pix.width = 640;
  fmt.fmt.pix.height = 480;
  fmt.fmt.pix.pixelformat = V4L2_PIX_FMT_MJPEG;
  fmt.fmt.pix.field = V4L2_FIELD_ANY;
  if (xioctl(fd, VIDIOC_S_FMT, &fmt) < 0 ||
      (fmt.fmt.pix.pixelformat != V4L2_PIX_FMT_MJPEG &&
       fmt.fmt.pix.pixelformat != V4L2_PIX_FMT_YUYV)) {
    fmt.fmt.pix.pixelformat = V4L2_PIX_FMT_YUYV;
    if (xioctl(fd, VIDIOC_S_FMT, &fmt) < 0) {
      close(fd);
      return false;
    }
  }
  outW = static_cast<int>(fmt.fmt.pix.width);
  outH = static_cast<int>(fmt.fmt.pix.height);
  uint32_t pixfmt = fmt.fmt.pix.pixelformat;

  v4l2_requestbuffers req{};
  req.count = 4;
  req.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
  req.memory = V4L2_MEMORY_MMAP;
  if (xioctl(fd, VIDIOC_REQBUFS, &req) < 0 || req.count == 0) {
    close(fd);
    return false;
  }

  struct MmapBuf { void *start = nullptr; size_t length = 0; };
  std::vector<MmapBuf> bufs(req.count);
  auto cleanupMmap = [&]() {
    for (auto &mb : bufs) {
      if (mb.start) munmap(mb.start, mb.length);
      mb.start = nullptr;
    }
    close(fd);
  };
  for (uint32_t i = 0; i < req.count; i++) {
    v4l2_buffer b{};
    b.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    b.memory = V4L2_MEMORY_MMAP;
    b.index = i;
    if (xioctl(fd, VIDIOC_QUERYBUF, &b) < 0) {
      cleanupMmap();
      return false;
    }
    bufs[i].length = b.length;
    bufs[i].start = mmap(nullptr, b.length, PROT_READ | PROT_WRITE, MAP_SHARED, fd, b.m.offset);
    if (bufs[i].start == MAP_FAILED) {
      bufs[i].start = nullptr;
      cleanupMmap();
      return false;
    }
    if (xioctl(fd, VIDIOC_QBUF, &b) < 0) {
      cleanupMmap();
      return false;
    }
  }

  v4l2_buf_type type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
  if (xioctl(fd, VIDIOC_STREAMON, &type) < 0) {
    cleanupMmap();
    return false;
  }

  bool captured = false;
  // Descartar los primeros frames de calentamiento; conservar el último válido.
  for (int attempt = 0; attempt < 6; attempt++) {
    pollfd pfd{};
    pfd.fd = fd;
    pfd.events = POLLIN;
    int sel = poll(&pfd, 1, 2000);
    if (sel <= 0) break;
    v4l2_buffer b{};
    b.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    b.memory = V4L2_MEMORY_MMAP;
    if (xioctl(fd, VIDIOC_DQBUF, &b) < 0) break;
    if (b.index < bufs.size() && b.bytesused > 0 && b.bytesused <= bufs[b.index].length) {
      const auto *ptr = static_cast<const unsigned char *>(bufs[b.index].start);
      if (attempt >= 3 || !captured) {
        if (pixfmt == V4L2_PIX_FMT_MJPEG && b.bytesused >= 2 && ptr[0] == 0xFF && ptr[1] == 0xD8) {
          jpegOut.assign(ptr, ptr + b.bytesused);
          captured = true;
        } else if (pixfmt == V4L2_PIX_FMT_YUYV &&
                   b.bytesused >= static_cast<size_t>(outW) * static_cast<size_t>(outH) * 2) {
          captured = yuyvToJpeg(ptr, outW, outH, quality, jpegOut);
        }
      }
    }
    xioctl(fd, VIDIOC_QBUF, &b);
  }

  xioctl(fd, VIDIOC_STREAMOFF, &type);
  cleanupMmap();
  return captured;
}

class ElurCameraModule : public ElurModule {
public:
  ~ElurCameraModule() override { alive_->store(false); }
  std::string name() const override { return "camera"; }

  void onCommand(int, const std::string &command, const std::string &argsJson,
                 Reply reply) override {
    Json args;
    if (!jsonParse(argsJson.empty() ? "{}" : argsJson, args)) {
      reply(false, "{\"code\":\"internal\",\"message\":\"args JSON inválidos\"}");
      return;
    }

    if (command == "isAvailable") {
      bool av = !findV4l2CaptureDevice().empty();
      reply(true, std::string("{\"available\":") + (av ? "true" : "false") + "}");
      return;
    }

    if (command == "capturePhoto") {
      std::string dev = findV4l2CaptureDevice();
      if (dev.empty()) {
        reply(false, "{\"code\":\"unavailable\",\"message\":\"no se encontró dispositivo de cámara V4L2 (/dev/video*)\"}");
        return;
      }
      const Json *q = args.get("quality");
      int quality = (q && q->kind == Json::Num) ? static_cast<int>(q->num) : 85;
      const Json *md = args.get("maxDimension");
      int maxDim = (md && md->kind == Json::Num && md->num > 0) ? static_cast<int>(md->num) : 0;
      const Json *inc = args.get("includeBase64");
      bool includeBase64 = !(inc && inc->kind == Json::Bool && !inc->b);

      auto alive = alive_;
      std::thread([alive, dev, quality, maxDim, includeBase64, reply = std::move(reply)]() mutable {
        std::vector<unsigned char> jpeg;
        int w = 0, h = 0;
        if (!captureV4l2Jpeg(dev, quality, jpeg, w, h) || jpeg.empty()) {
          postReply(alive, std::move(reply), false,
                    "{\"code\":\"unavailable\",\"message\":" + jsonQuote("falló captura V4L2 en " + dev) + "}");
          return;
        }
        if (maxDim > 0 && std::max(w, h) > maxDim) {
          GInputStream *mis = g_memory_input_stream_new_from_data(jpeg.data(), static_cast<gssize>(jpeg.size()), nullptr);
          GdkPixbuf *pb = gdk_pixbuf_new_from_stream(mis, nullptr, nullptr);
          g_object_unref(mis);
          if (pb) {
            int pw = gdk_pixbuf_get_width(pb);
            int ph = gdk_pixbuf_get_height(pb);
            double ratio = static_cast<double>(maxDim) / static_cast<double>(std::max(pw, ph));
            int nw = std::max(1, static_cast<int>(pw * ratio));
            int nh = std::max(1, static_cast<int>(ph * ratio));
            GdkPixbuf *scaled = gdk_pixbuf_scale_simple(pb, nw, nh, GDK_INTERP_BILINEAR);
            g_object_unref(pb);
            if (scaled) {
              gchar *sbuf = nullptr;
              gsize slen = 0;
              std::string qStr = std::to_string(std::clamp(quality, 10, 100));
              if (gdk_pixbuf_save_to_buffer(scaled, &sbuf, &slen, "jpeg", nullptr, "quality", qStr.c_str(), nullptr) && sbuf && slen > 0) {
                jpeg.assign(reinterpret_cast<unsigned char *>(sbuf), reinterpret_cast<unsigned char *>(sbuf) + slen);
                w = nw;
                h = nh;
              }
              g_free(sbuf);
              g_object_unref(scaled);
            }
          }
        }
        int tmpFd = -1;
        std::string outPath = createSecureTempFile("elur-cam-", ".jpg", tmpFd);
        if (tmpFd >= 0) {
          size_t written = 0;
          while (written < jpeg.size()) {
            ssize_t n = write(tmpFd, jpeg.data() + written, jpeg.size() - written);
            if (n <= 0) { if (errno == EINTR) continue; break; }
            written += static_cast<size_t>(n);
          }
          close(tmpFd);
        }

        std::string b64;
        if (includeBase64) {
          gchar *enc = g_base64_encode(jpeg.data(), jpeg.size());
          if (enc) {
            b64 = enc;
            g_free(enc);
          }
        }
        std::string res = "{\"canceled\":false,\"mimeType\":\"image/jpeg\",\"width\":" +
                          std::to_string(w) + ",\"height\":" + std::to_string(h) +
                          ",\"size\":" + std::to_string(jpeg.size()) +
                          ",\"uri\":" + jsonQuote("file://" + outPath);
        if (!b64.empty()) {
          res += ",\"base64\":" + jsonQuote(b64) +
                 ",\"dataUri\":" + jsonQuote("data:image/jpeg;base64," + b64);
        }
        res += "}";
        postReply(alive, std::move(reply), true, std::move(res));
      }).detach();
      return;
    }

    if (command == "captureVideo") {
      reply(false, "{\"code\":\"unavailable\",\"message\":\"captureVideo no soportado aún en Linux V4L2\"}");
      return;
    }

    reply(false, "{\"code\":\"unsupported\",\"message\":\"comando camera desconocido\"}");
  }

private:
  std::shared_ptr<std::atomic<bool>> alive_ = std::make_shared<std::atomic<bool>>(true);
};

} // namespace

void elurjs_camera_register() {
  elur::modules::registry().registerModule(
      std::make_unique<ElurCameraModule>());
}
