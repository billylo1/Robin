package org.evergreenlabs.robin.ui

import android.annotation.SuppressLint
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import org.evergreenlabs.robin.AppGraph
import org.evergreenlabs.robin.R
import org.evergreenlabs.robin.firebase.FlipboardMagazine
import org.evergreenlabs.robin.firebase.FlipboardUser
import org.evergreenlabs.robin.firebase.RssFeedService

private enum class FlipboardStep {
    LOADING,
    SIGN_IN,
    PICK_MAGAZINE,
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FlipboardConnectDialog(onDismiss: () -> Unit) {
    val rssStore = AppGraph.rssFeed
    val rssState by rssStore.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()

    var step by remember { mutableStateOf(FlipboardStep.LOADING) }
    var user by remember { mutableStateOf<FlipboardUser?>(null) }
    var magazines by remember { mutableStateOf<List<FlipboardMagazine>>(emptyList()) }
    var capturedCookies by remember { mutableStateOf<String?>(null) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var isConnecting by remember { mutableStateOf(false) }
    var webViewReloadTick by remember { mutableIntStateOf(0) }

    fun loadMagazines(cookies: String?, fallbackToSignIn: Boolean) {
        scope.launch {
            step = FlipboardStep.LOADING
            errorMessage = null
            try {
                val resp = rssStore.fetchFlipboardMagazines(cookies)
                user = resp.user
                magazines = resp.magazines
                capturedCookies = cookies
                step = FlipboardStep.PICK_MAGAZINE
            } catch (e: Exception) {
                errorMessage = if (fallbackToSignIn) null else e.message
                step = FlipboardStep.SIGN_IN
            }
        }
    }

    LaunchedEffect(Unit) {
        val localCookies = RssFeedService.extractFlipboardCookies()
        if (localCookies != null || rssState.flipboard?.enabled == true) {
            loadMagazines(localCookies, fallbackToSignIn = true)
        } else {
            step = FlipboardStep.SIGN_IN
        }
    }

    Dialog(
        onDismissRequest = { if (!isConnecting) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = {
                        Text(
                            stringResource(
                                if (step == FlipboardStep.SIGN_IN) {
                                    R.string.flipboard_sign_in_title
                                } else {
                                    R.string.flipboard_select_magazine_title
                                },
                            ),
                        )
                    },
                    navigationIcon = {
                        TextButton(
                            onClick = onDismiss,
                            enabled = !isConnecting,
                        ) {
                            Text(stringResource(R.string.rss_feed_cancel))
                        }
                    },
                    actions = {
                        if (step == FlipboardStep.PICK_MAGAZINE) {
                            TextButton(
                                onClick = {
                                    RssFeedService.clearFlipboardCookies()
                                    capturedCookies = null
                                    errorMessage = null
                                    webViewReloadTick++
                                    step = FlipboardStep.SIGN_IN
                                },
                                enabled = !isConnecting,
                            ) {
                                Text(stringResource(R.string.flipboard_switch_account))
                            }
                        }
                    },
                )
            },
        ) { innerPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                when (step) {
                    FlipboardStep.LOADING -> {
                        Column(
                            modifier = Modifier.align(Alignment.Center),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            CircularProgressIndicator()
                            Text(
                                text = stringResource(R.string.flipboard_loading_magazines),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }

                    FlipboardStep.SIGN_IN -> {
                        Column(modifier = Modifier.fillMaxSize()) {
                            errorMessage?.takeIf { it.isNotBlank() }?.let { err ->
                                Text(
                                    text = err,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.error,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 16.dp, vertical = 8.dp),
                                )
                            }
                            FlipboardLoginWebView(
                                reloadTick = webViewReloadTick,
                                modifier = Modifier.weight(1f),
                                onSessionDetected = { cookies ->
                                    loadMagazines(cookies, fallbackToSignIn = false)
                                },
                            )
                        }
                    }

                    FlipboardStep.PICK_MAGAZINE -> {
                        LazyColumn(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(horizontal = 16.dp),
                        ) {
                            user?.screenname?.takeIf { it.isNotBlank() }?.let { handle ->
                                item {
                                    Text(
                                        text = stringResource(R.string.flipboard_signed_in_as, handle),
                                        style = MaterialTheme.typography.labelLarge,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(vertical = 10.dp),
                                    )
                                }
                            }

                            if (magazines.isEmpty()) {
                                item {
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(vertical = 16.dp),
                                        verticalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Text(
                                            text = stringResource(R.string.flipboard_no_magazines_title),
                                            style = MaterialTheme.typography.titleSmall,
                                        )
                                        Text(
                                            text = stringResource(R.string.flipboard_no_magazines_message),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                        OutlinedButton(
                                            onClick = {
                                                loadMagazines(capturedCookies, fallbackToSignIn = true)
                                            },
                                        ) {
                                            Text(stringResource(R.string.flipboard_refresh_list))
                                        }
                                    }
                                }
                            } else {
                                items(magazines, key = { it.magazineTarget }) { mag ->
                                    val isSelected = rssState.flipboard?.magazineTarget == mag.magazineTarget
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable(enabled = !isConnecting) {
                                                scope.launch {
                                                    isConnecting = true
                                                    errorMessage = null
                                                    try {
                                                        rssStore.connectFlipboardMagazine(
                                                            magazineTarget = mag.magazineTarget,
                                                            flipboardCookies = capturedCookies,
                                                        )
                                                        onDismiss()
                                                    } catch (e: Exception) {
                                                        errorMessage = e.message
                                                            ?: "Failed to connect magazine."
                                                    } finally {
                                                        isConnecting = false
                                                    }
                                                }
                                            }
                                            .padding(vertical = 14.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = mag.title,
                                                style = MaterialTheme.typography.bodyLarge,
                                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                                                color = MaterialTheme.colorScheme.onSurface,
                                            )
                                            Spacer(modifier = Modifier.height(2.dp))
                                            val visLabel = if (mag.visibility == "private") {
                                                stringResource(R.string.flipboard_visibility_private)
                                            } else {
                                                stringResource(R.string.flipboard_visibility_public)
                                            }
                                            val meta = if (mag.itemCount != null) {
                                                "$visLabel • ${mag.itemCount} ${if (mag.itemCount == 1) "item" else "items"}"
                                            } else {
                                                visLabel
                                            }
                                            Text(
                                                text = meta,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                        Spacer(modifier = Modifier.width(8.dp))
                                        if (isConnecting) {
                                            CircularProgressIndicator(
                                                modifier = Modifier.size(18.dp),
                                                strokeWidth = 2.dp,
                                            )
                                        } else if (isSelected) {
                                            Text(
                                                text = stringResource(R.string.flipboard_selected_badge),
                                                style = MaterialTheme.typography.labelMedium,
                                                color = MaterialTheme.colorScheme.primary,
                                            )
                                        }
                                    }
                                    HorizontalDivider()
                                }

                                item {
                                    Text(
                                        text = stringResource(R.string.flipboard_sync_footer),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(vertical = 12.dp),
                                    )
                                }
                            }

                            errorMessage?.takeIf { it.isNotBlank() }?.let { err ->
                                item {
                                    Text(
                                        text = err,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.error,
                                        modifier = Modifier.padding(vertical = 8.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun FlipboardLoginWebView(
    reloadTick: Int,
    modifier: Modifier = Modifier,
    onSessionDetected: (String) -> Unit,
) {
    var delivered by remember(reloadTick) { mutableStateOf(false) }

    AndroidView(
        modifier = modifier.fillMaxWidth(),
        factory = { context ->
            WebView(context).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                CookieManager.getInstance().setAcceptCookie(true)
                CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView?, url: String?) {
                        super.onPageFinished(view, url)
                        if (delivered) return
                        val uri = runCatching { Uri.parse(url ?: "") }.getOrNull()
                        val host = uri?.host?.lowercase().orEmpty()
                        val path = uri?.path?.lowercase().orEmpty()
                        val isFlipboardHost = host == "flipboard.com" || host.endsWith(".flipboard.com")
                        val isPostLogin = isFlipboardHost &&
                            !path.contains("login") &&
                            !path.contains("signin") &&
                            !path.contains("join")
                        if (RssFeedService.hasFlipboardLoginCookie() || isPostLogin) {
                            val cookies = RssFeedService.extractFlipboardCookies()
                            if (!cookies.isNullOrBlank()) {
                                delivered = true
                                onSessionDetected(cookies)
                            }
                        }
                    }
                }
                loadUrl("https://flipboard.com/login")
            }
        },
        update = { webView ->
            val tagTick = webView.tag as? Int
            if (tagTick != reloadTick) {
                webView.tag = reloadTick
                delivered = false
                webView.loadUrl("https://flipboard.com/login")
            }
        },
    )
}
