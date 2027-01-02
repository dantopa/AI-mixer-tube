package app.bagracho

import android.app.Activity
import android.os.Bundle

/** What the page opens when he does not answer. Nothing is seen: he wakes up, and the page is still there. */
class WakeActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        FishermanService.on(this)
        finish()
    }
}
