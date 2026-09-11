package com.elur.universal

import android.content.Context
import android.widget.EditText

/**
 * EditText con callback de selección (evento `select` — ADR-0021).
 * onSelectionChanged es protected en EditText → requiere subclase.
 * Payload "start,end" (convención callHandlerWithString).
 */
class ElurEditText(context: Context) : EditText(context) {
    var onSelect: ((String) -> Unit)? = null

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        super.onSelectionChanged(selStart, selEnd)
        if (selStart >= 0) onSelect?.invoke("$selStart,$selEnd")
    }
}
