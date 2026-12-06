package com.elur.universal

import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/**
 * ADR-0071 / U17 — ImageService: pipeline acotado de imágenes con identidad de request y holder.
 *
 * Clase PURA de JVM (sin tipos Android): V = vista (prod ImageView), B = bitmap decodificado (prod
 * Bitmap). Toda la semántica corre en `testDebugUnitTest` sin Robolectric; el renderer solo inyecta
 * las primitivas del target (fetch/decode/deliver/base64/log).
 *
 * Contratos que cierra la auditoría:
 *
 * - **Identidad de request** = (src, bucket destino): el decode se samplea al tamaño destino — dos
 * vistas con distinto bucket NO comparten fetch ni cache; la URL sola no identifica el recurso.
 * - **Waiters deduplicados por view**: un rebind de la misma vista con la misma src en vuelo
 * reemplaza su waiter (holderId nuevo) — nunca se acumulan entregas repetidas por rebind.
 * - **Purga por holder**: deleteNode(listId) pasa las vistas de los holders (pseudo-ids negativos
 * fuera de `views`) — la purga va por identidad de vista.
 * - **Budgets**: waiters por request acotados, bytes materializados en vuelo contados, y bytes
 * entregados a vistas vivas contados — la cota de cache no ignora los bitmaps que las vistas
 * retienen (deliveredBytes alimenta liveBytes).
 * - **data:** el tamaño decodificado se estima del payload base64 ANTES de materializar el
 * ByteArray — un data: enorme se rechaza sin decodificar un byte.
 */
class ElurImageService<V : Any, B : Any>(
        private val submit: (task: () -> Unit) -> Unit,
        private val postMain: (action: () -> Unit) -> Unit,
        private val fetchRemote: (src: String) -> ByteArray,
        private val fetchLocal: (src: String) -> ByteArray,
        private val decode: (bytes: ByteArray, targetPx: Int) -> B?,
        private val setImage: (view: V, bmp: B?) -> Unit,
        private val tagOf: (view: V) -> String?,
        private val isAlive: (holderId: Int, view: V) -> Boolean,
        private val byteCountOf: (bmp: B) -> Int,
        private val decodeBase64: (payload: String) -> ByteArray,
        private val log: (msg: String, err: Throwable?) -> Unit,
        /**
         * ADR-0204: entrega final con el bitmap (o null si falló). El renderer
         * decide fallback/`load`/`error` — el servicio no conoce eventos ni
         * props, solo el resultado de la materialización.
         */
        private val onDelivered: (holderId: Int, view: V, bmp: B?) -> Unit = { _, _, _ -> },
        /**
         * ADR-0115: fetch+decode remoto delegado (Coil). Cuando se provee, `loadRemote` lo usa en
         * vez del par fetchRemote+decode — la identidad de request (src+bucket), waiters, budgets y
         * purga se conservan idénticos; solo cambia quién materializa el bitmap. `null` → path
         * clásico HttpURLConnection+decodeSampled.
         */
        private val fetchRemoteDecoded: ((src: String, targetPx: Int) -> B?)? = null,
        /**
         * ADR-0242: caché en disco LRU opcional (puro JVM, sin tipos Android).
         * Cuando se provee `diskCacheDir`, los bytes descargados por `fetchRemote`
         * se persisten en disco (clave SHA-256 de src+bucket) con evicción LRU por mtime.
         */
        private val diskCacheDir: java.io.File? = null,
        private val maxDiskCacheBytes: Long = DEFAULT_MAX_DISK_BYTES,
) {
    /** Clave de request/cache: src + bucket de destino. */
    private data class ReqKey(val src: String, val bucket: Int)

    private class Waiter<V : Any>(var holderId: Int, val view: V)

    /** LRU por bytes — LinkedHashMap access-order (puro JVM). */
    private class ByteLruCache<K, B>(
            private val maxBytes: Int,
            private val byteCountOf: (B) -> Int,
    ) {
        private val map = object : LinkedHashMap<K, B>(16, 0.75f, true) {}
        private var bytes = 0

        @Synchronized fun get(k: K): B? = map[k]

        @Synchronized
        fun put(k: K, v: B) {
            map.remove(k)?.let { bytes -= byteCountOf(it) }
            map[k] = v
            bytes += byteCountOf(v)
            while (bytes > maxBytes && map.isNotEmpty()) {
                val eldest = map.entries.iterator().next()
                bytes -= byteCountOf(eldest.value)
                map.remove(eldest.key)
            }
        }

        @Synchronized fun size(): Int = bytes
        @Synchronized fun entryCount(): Int = map.size
        @Synchronized
        fun evictAll() {
            map.clear()
            bytes = 0
        }
    }

    private val cache = ByteLruCache<ReqKey, B>(MAX_CACHE_BYTES, byteCountOf)
    private val inFlight = HashMap<ReqKey, CopyOnWriteArrayList<Waiter<V>>>()

    /**
     * Bytes entregados a vistas vivas — WeakHashMap: una view GC'd descuenta sola, sin purge
     * manual.
     */
    private val deliveredBytes = WeakHashMap<V, Int>()
    private val liveBytesTotal = AtomicInteger(0)

    /** Bytes de fetch materializados en vuelo (métrica TCK). */
    private val inFlightBytes = AtomicInteger(0)

    @Volatile var destroyed = false

    /**
     * Punto de entrada único. `targetPx` cuantiza a bucket — la request identity incluye el destino
     * (un thumb y un full de la misma src son recursos distintos).
     */
    fun load(holderId: Int, view: V, src: String, targetPx: Int) {
        if (destroyed) return
        when {
            src.startsWith("http") -> loadRemote(holderId, view, src, targetPx)
            src.startsWith("data:") -> loadDataUri(holderId, view, src, targetPx)
            else -> loadLocal(holderId, view, src, targetPx)
        }
    }

    private fun diskFileFor(key: ReqKey): java.io.File? {
        val dir = diskCacheDir ?: return null
        val md = java.security.MessageDigest.getInstance("SHA-256")
        val digest = md.digest("${key.src}#${key.bucket}".toByteArray(Charsets.UTF_8))
        val hex = digest.joinToString("") { "%02x".format(it) }
        return java.io.File(dir, "$hex.img")
    }

    private fun readDiskCache(key: ReqKey): ByteArray? {
        val f = diskFileFor(key) ?: return null
        if (!f.isFile) return null
        return try {
            f.setLastModified(System.currentTimeMillis())
            val bytes = f.readBytes()
            if (bytes.isNotEmpty() && bytes.size <= MAX_IMAGE_BYTES) bytes else null
        } catch (_: Exception) {
            null
        }
    }

    private fun writeDiskCache(key: ReqKey, bytes: ByteArray) {
        val dir = diskCacheDir ?: return
        if (bytes.isEmpty() || bytes.size > MAX_IMAGE_BYTES) return
        try {
            if (!dir.exists()) dir.mkdirs()
            val target = diskFileFor(key) ?: return
            val tmp = java.io.File(dir, "${target.name}.tmp")
            tmp.writeBytes(bytes)
            tmp.renameTo(target)
            trimDiskCache(dir)
        } catch (_: Exception) {
            // Fallo de E/S en disco nunca rompe la entrega en memoria.
        }
    }

    private fun trimDiskCache(dir: java.io.File) {
        val files = dir.listFiles { f -> f.isFile && f.name.endsWith(".img") } ?: return
        var total = 0L
        for (f in files) total += f.length()
        if (total <= maxDiskCacheBytes) return
        files.sortBy { it.lastModified() }
        for (f in files) {
            if (total <= maxDiskCacheBytes) break
            val len = f.length()
            if (f.delete()) total -= len
        }
    }

    private fun loadRemote(holderId: Int, view: V, src: String, targetPx: Int) {
        val key = ReqKey(src, destBucket(targetPx))
        cache.get(key)?.let { bmp ->
            deliver(holderId, view, src, bmp)
            return
        }
        val first: Boolean
        synchronized(inFlight) {
            val prev = inFlight[key]
            if (prev != null) {
                first = false
                addWaiter(prev, holderId, view)
            } else {
                first = true
                inFlight[key] =
                        CopyOnWriteArrayList<Waiter<V>>().apply { add(Waiter(holderId, view)) }
            }
        }
        if (!first) return

        try {
            submit {
                var bmp: B? = null
                var fetched = 0
                try {
                    val cachedBytes = readDiskCache(key)
                    if (cachedBytes != null) {
                        bmp = decode(cachedBytes, key.bucket)
                    }
                    if (bmp == null) {
                        if (fetchRemoteDecoded != null) {
                            bmp = fetchRemoteDecoded.invoke(src, key.bucket)
                        } else {
                            val bytes = fetchRemote(src)
                            fetched = bytes.size
                            inFlightBytes.addAndGet(fetched)
                            bmp = decode(bytes, key.bucket)
                            if (bmp != null) writeDiskCache(key, bytes)
                        }
                    }
                    // Presión total: si las vistas ya retienen más que el
                    // presupuesto live, cachear solo degrada — se entrega
                    // sin cachear (la entrega no depende del cache).
                    if (bmp != null && liveBytesTotal.get() <= MAX_LIVE_BYTES) {
                        cache.put(key, bmp)
                    }
                } catch (e: Exception) {
                    log("remote image failed: $src", e)
                } finally {
                    inFlightBytes.addAndGet(-fetched)
                }
                flushWaiters(key, src, bmp)
            }
        } catch (e: java.util.concurrent.RejectedExecutionException) {
            // Cola llena: la entrada sale y los waiters se liquidan con
            // null (fallback/`error`), sin entrega fantasma — antes se
            // descartaban en silencio y la vista quedaba sin evento.
            log("image queue full: $src", e)
            flushWaiters(key, src, null)
        }
    }

    private fun loadDataUri(holderId: Int, view: V, src: String, targetPx: Int) {
        if (estimateDataUriBytes(src) > MAX_IMAGE_BYTES) {
            log("data: image over ${MAX_IMAGE_BYTES}B", null)
            // Mismo guard que deliver: una vista rebindeada no se limpia.
            // Pasa por deliverLater para que el renderer reciba el fallo
            // (fallback/`error`) — antes se limpiaba la vista en silencio.
            deliverLater(holderId, view, src, null)
            return
        }
        try {
            submit {
                var bmp: B? = null
                try {
                    val bytes = decodeBase64(src.substringAfter(","))
                    if (bytes.size <= MAX_IMAGE_BYTES) {
                        bmp = decode(bytes, destBucket(targetPx))
                    } else {
                        log("data: image over ${MAX_IMAGE_BYTES}B", null)
                    }
                } catch (e: Exception) {
                    log("data: image decode failed", e)
                }
                deliverLater(holderId, view, src, bmp)
            }
        } catch (e: java.util.concurrent.RejectedExecutionException) {
            // ADR-0204: la cola acotada rechaza también data:/local;
            // el resultado null dispara fallback/`error` en vez de dejar
            // la vista colgada sin evento.
            log("image queue full: data uri", e)
            deliverLater(holderId, view, src, null)
        }
    }

    private fun loadLocal(holderId: Int, view: V, src: String, targetPx: Int) {
        try {
            submit {
                var bmp: B? = null
                try {
                    val bytes = fetchLocal(src)
                    bmp = decode(bytes, destBucket(targetPx))
                } catch (e: Exception) {
                    log("local image failed: $src", e)
                }
                deliverLater(holderId, view, src, bmp)
            }
        } catch (e: java.util.concurrent.RejectedExecutionException) {
            log("image queue full: $src", e)
            deliverLater(holderId, view, src, null)
        }
    }

    /**
     * Añade (holderId, view) deduplicado por view: un rebind con la misma src actualiza el holderId
     * en vez de duplicar la entrega. Cota de waiters por request — el overflow descarta (el tag
     * queda; el próximo bind reintenta).
     */
    private fun addWaiter(list: CopyOnWriteArrayList<Waiter<V>>, holderId: Int, view: V) {
        for (w in list) {
            if (w.view === view) {
                w.holderId = holderId
                return
            }
        }
        if (list.size >= MAX_WAITERS_PER_REQUEST) return
        list.add(Waiter(holderId, view))
    }

    private fun flushWaiters(key: ReqKey, src: String, bmp: B?) {
        postMain {
            if (destroyed) return@postMain
            val list = synchronized(inFlight) { inFlight.remove(key) } ?: return@postMain
            for (w in list) {
                // Generación por contenido (tag == src) + nodo vivo:
                // rebind a otra src o delete cancelan la entrega.
                if (tagOf(w.view) == src && isAlive(w.holderId, w.view)) {
                    deliver(w.holderId, w.view, src, bmp)
                }
            }
        }
    }

    private fun deliverLater(holderId: Int, view: V, src: String, bmp: B?) {
        postMain {
            if (destroyed) return@postMain
            if (tagOf(view) == src && isAlive(holderId, view)) {
                deliver(holderId, view, src, bmp)
            }
        }
    }

    private fun deliver(holderId: Int, view: V, src: String, bmp: B?) {
        if (tagOf(view) != src || !isAlive(holderId, view)) return
        val prev = deliveredBytes.put(view, bmp?.let(byteCountOf) ?: 0)
        liveBytesTotal.addAndGet((bmp?.let(byteCountOf) ?: 0) - (prev ?: 0))
        setImage(view, bmp)
        onDelivered(holderId, view, bmp)
    }

    /** Purga waiters de una vista concreta (delete-node de imagen). */
    fun removeView(view: V) {
        synchronized(inFlight) {
            inFlight.values.forEach { list -> list.removeAll { it.view === view } }
        }
        deliveredBytes.remove(view)?.let { liveBytesTotal.addAndGet(-it) }
    }

    /**
     * Purga por conjunto de vistas de holder — deleteNode(listId) las pasa; los pseudo-ids no
     * existen en `views`, la purga va por view.
     */
    fun removeViews(views: Collection<V>) {
        val set = Collections.newSetFromMap(WeakHashMap<V, Boolean>())
        set.addAll(views)
        synchronized(inFlight) {
            inFlight.values.forEach { list -> list.removeAll { it.view in set } }
        }
        for (v in views) {
            deliveredBytes.remove(v)?.let { liveBytesTotal.addAndGet(-it) }
        }
    }

    fun clear() {
        destroyed = true
        synchronized(inFlight) { inFlight.clear() }
        deliveredBytes.clear()
        liveBytesTotal.set(0)
        inFlightBytes.set(0)
        cache.evictAll()
    }

    /** Métricas para el TCK de plataforma (U17). */
    fun stats(): Map<String, Int> =
            mapOf(
                    "cacheBytes" to cache.size(),
                    "cacheEntries" to cache.entryCount(),
                    "inFlight" to synchronized(inFlight) { inFlight.size },
                    "inFlightBytes" to inFlightBytes.get(),
                    "liveBytes" to liveBytesTotal.get(),
            )

    companion object {
        /** Caché en disco LRU por defecto: 50 MiB (ADR-0242). */
        const val DEFAULT_MAX_DISK_BYTES = 50L * 1024L * 1024L
        const val MAX_IMAGE_BYTES = 16 * 1024 * 1024
        const val MAX_IMAGE_SIDE = 1024
        const val MAX_IMAGE_QUEUE = 64
        const val MAX_WAITERS_PER_REQUEST = 64
        const val MAX_CACHE_BYTES = 16 * 1024 * 1024
        /**
         * Presupuesto de bitmaps entregados a vistas vivas — por encima el cache deja de crecer
         * (las vistas ya retienen el límite).
         */
        const val MAX_LIVE_BYTES = 64 * 1024 * 1024

        /**
         * Bucket de destino: cuantiza el tamaño del view a potencias de dos (64..1024) — dos vistas
         * dentro del mismo bucket comparten fetch/cache; entre buckets no (el decode difiere).
         */
        fun destBucket(targetPx: Int): Int {
            if (targetPx <= 0) return MAX_IMAGE_SIDE
            var b = 64
            while (b < targetPx && b < MAX_IMAGE_SIDE) b *= 2
            return minOf(b, MAX_IMAGE_SIDE)
        }

        /**
         * Tamaño decodificado estimado de un data: URI — base64 codifica 3 bytes por cada 4 chars;
         * el payload lo declara sin decodificar.
         */
        fun estimateDataUriBytes(src: String): Long {
            val comma = src.indexOf(',')
            if (comma < 0) return 0
            val payloadLen = (src.length - comma - 1).toLong()
            return payloadLen * 3 / 4
        }
    }
}
