package com.elur.universal

import android.content.Context
import android.widget.EditText

/**
 * EditText con callback de selección (evento `select` — ADR-0021). onSelectionChanged es protected
 * en EditText → requiere subclase. Payload "start,end" (convención callHandlerWithString).
 */
class ElurEditText(context: Context) : EditText(context) {
    var onSelect: ((Int, Int) -> Unit)? = null

    init {
        // ADR-0125/0225: sin el cromo Material (underline/fondo del tema) —
        // fondo, borde y padding los pinta el estilo Elur del documento,
        // igual que `appearance:none` en web y el reset CSS en Linux.
        background = null
    }

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        super.onSelectionChanged(selStart, selEnd)
        if (selStart >= 0) onSelect?.invoke(selStart, selEnd)
    }
}
