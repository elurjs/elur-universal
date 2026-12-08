package com.elurjs.securestorage

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import com.elur.universal.ElurModule
import com.elur.universal.ModuleReply
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

/**
 * ADR-0242 — binding Android del módulo "secure_storage" (@elurjs/secure-storage).
 * Cifra cada valor con AES-256-GCM usando una clave simétrica no exportable
 * almacenada en AndroidKeyStore, y persiste el ciphertext (iv||ct en Base64) en
 * un SharedPreferences privado `elur_secure_storage`.
 */
class ElurSecureStorageModule(private val context: Context) : ElurModule {
    override val name: String = "secure_storage"

    private val prefs by lazy {
        context.getSharedPreferences("elur_secure_storage", Context.MODE_PRIVATE)
    }

    private fun getOrCreateMasterKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        gen.init(spec)
        return gen.generateKey()
    }

    private fun encrypt(plain: String, aad: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateMasterKey())
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        val iv = cipher.iv
        val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(1 + iv.size + ct.size)
        combined[0] = iv.size.toByte()
        System.arraycopy(iv, 0, combined, 1, iv.size)
        System.arraycopy(ct, 0, combined, 1 + iv.size, ct.size)
        return Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String, aad: String): String? {
        return try {
            val raw = Base64.decode(encoded, Base64.NO_WRAP)
            if (raw.size < 14) return null
            val ivLen = raw[0].toInt() and 0xFF
            if (raw.size < 1 + ivLen + 16) return null
            val iv = raw.copyOfRange(1, 1 + ivLen)
            val ct = raw.copyOfRange(1 + ivLen, raw.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateMasterKey(), GCMParameterSpec(128, iv))
            cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
            String(cipher.doFinal(ct), Charsets.UTF_8)
        } catch (_: Throwable) {
            null
        }
    }

    private fun nsPrefix(ns: String): String = "${ns.length}:$ns:"
    private fun fullKey(ns: String, key: String): String = "${nsPrefix(ns)}$key"

    private fun isKeyHardwareBacked(): Boolean {
        return try {
            val key = getOrCreateMasterKey()
            val factory = SecretKeyFactory.getInstance(key.algorithm, ANDROID_KEYSTORE)
            val info = factory.getKeySpec(key, KeyInfo::class.java) as KeyInfo
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                info.securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT ||
                    info.securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX
            } else {
                @Suppress("DEPRECATION")
                info.isInsideSecureHardware
            }
        } catch (_: Throwable) {
            false
        }
    }

    override fun onCommand(id: Int, command: String, argsJson: String, reply: ModuleReply) {
        try {
            val args = if (argsJson.isBlank()) JSONObject() else JSONObject(argsJson)
            val ns = args.optString("namespace", "default").ifBlank { "default" }
            when (command) {
                "info" -> {
                    val out = JSONObject()
                        .put("backend", "android-keystore-aes256-gcm")
                        .put("hardwareBacked", isKeyHardwareBacked())
                    reply.ok(out.toString())
                }
                "get" -> {
                    val key = args.optString("key", "")
                    val full = fullKey(ns, key)
                    val encVal = prefs.getString(full, null)
                    val value = if (encVal != null) decrypt(encVal, full) else null
                    val out = JSONObject().put("value", value ?: JSONObject.NULL)
                    reply.ok(out.toString())
                }
                "set" -> {
                    val key = args.optString("key", "")
                    val value = args.optString("value", "")
                    val full = fullKey(ns, key)
                    val encVal = encrypt(value, full)
                    prefs.edit().putString(full, encVal).apply()
                    reply.ok("{\"ok\":true}")
                }
                "del" -> {
                    val key = args.optString("key", "")
                    prefs.edit().remove(fullKey(ns, key)).apply()
                    reply.ok("{\"ok\":true}")
                }
                "has" -> {
                    val key = args.optString("key", "")
                    val exists = prefs.contains(fullKey(ns, key))
                    reply.ok(JSONObject().put("exists", exists).toString())
                }
                "clear" -> {
                    val prefix = nsPrefix(ns)
                    val ed = prefs.edit()
                    for (k in prefs.all.keys) {
                        if (k.startsWith(prefix)) ed.remove(k)
                    }
                    ed.apply()
                    reply.ok("{\"ok\":true}")
                }
                else -> reply.err("unsupported", "comando secure_storage desconocido: $command")
            }
        } catch (t: Throwable) {
            reply.err("internal", t.message ?: "error en secure_storage")
        }
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "elur_secure_storage_master_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
