package com.tunebox.app

import android.app.Application
import android.content.Context
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.Call
import java.io.IOException

enum class Tab { LIBRARY, PLAYLISTS }

data class UiState(
    val tab: Tab = Tab.LIBRARY,
    val query: String = "",
    val songs: List<Song> = emptyList(),
    val playlists: List<Playlist> = emptyList(),
    val openPlaylist: Playlist? = null,
    val online: Boolean = false,
    val nowPlaying: Song? = null,
    val isPlaying: Boolean = false,
    val error: String? = null,
)

/** Keeps the screen state, the live connection to the server and the audio player across rotations. */
class MainViewModel(app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("tunebox", Context.MODE_PRIVATE)

    var api = Api(prefs.getString("server", null) ?: DEFAULT_SERVER)
        private set
    val state = MutableStateFlow(UiState())
    private val messageChannel = Channel<String>(Channel.BUFFERED)
    val messages = messageChannel.receiveAsFlow()

    val player: ExoPlayer = ExoPlayer.Builder(app).build().apply {
        val attributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build()
        setAudioAttributes(attributes, true)
        setHandleAudioBecomingNoisy(true)
    }
    private var queue: List<Song> = emptyList()

    private var refreshJob: Job? = null
    private var eventsJob: Job? = null
    private var eventsCall: Call? = null

    init {
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) = state.update { it.copy(isPlaying = isPlaying) }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                val song = queue.find { it.id == mediaItem?.mediaId } ?: return
                state.update { it.copy(nowPlaying = song) }
                viewModelScope.launch { runCatching { api.countPlay(song.id) } }
            }

            override fun onPlayerError(error: PlaybackException) {
                messageChannel.trySend("Could not play: ${error.errorCodeName}")
            }
        })
        refresh()
        listen()
    }

    // ---------- live synchronization ----------

    /** Same mechanism as the browser client: any change made by any client triggers a refresh. */
    private fun listen() {
        eventsJob?.cancel()
        eventsCall?.cancel()
        val api = api
        eventsJob = viewModelScope.launch(Dispatchers.IO) {
            while (isActive) {
                val call = api.eventsCall()
                eventsCall = call
                if (!isActive) return@launch
                try {
                    api.readEvents(call) { event ->
                        if (event == "hello") state.update { it.copy(online = true) }
                        refresh(debounce = event == "change")
                    }
                } catch (_: IOException) {
                    // server unreachable: retry below
                }
                if (isActive) state.update { it.copy(online = false) }
                delay(2000)
            }
        }
    }

    fun refresh(debounce: Boolean = false) {
        viewModelScope.launch {
            refreshJob?.cancel()
            refreshJob = launch { load(debounce) }
        }
    }

    private suspend fun load(debounce: Boolean) {
        if (debounce) delay(100)
        try {
            val songs = api.songs(state.value.query)
            val playlists = api.playlists()
            val open = state.value.openPlaylist?.let {
                try {
                    api.playlist(it.id)
                } catch (e: ApiException) {
                    if (e.status == 404) null else throw e // deleted from another client
                }
            }
            queue = queue.map { old -> songs.find { it.id == old.id } ?: old }
            state.update { s ->
                s.copy(
                    songs = songs, playlists = playlists, openPlaylist = open, error = null,
                    nowPlaying = s.nowPlaying?.let { now -> queue.find { it.id == now.id } ?: now },
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            state.update { it.copy(error = "Could not connect to ${api.baseUrl}\n${e.message}") }
        }
    }

    fun setServer(url: String) {
        prefs.edit().putString("server", url).apply()
        api = Api(url)
        state.update { it.copy(online = false, openPlaylist = null) }
        refresh()
        listen()
    }

    // ---------- navigation ----------

    fun selectTab(tab: Tab) = state.update { it.copy(tab = tab) }

    fun search(query: String) {
        if (query == state.value.query) return
        state.update { it.copy(query = query) }
        refresh(debounce = true)
    }

    fun open(playlist: Playlist) = action { state.update { it.copy(openPlaylist = api.playlist(playlist.id)) } }

    fun closePlaylist() = state.update { it.copy(openPlaylist = null) }

    /** Runs an API call and reports its error; the server event refreshes the screen afterwards. */
    fun action(success: String? = null, block: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                block()
                success?.let { messageChannel.trySend(it) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                messageChannel.trySend(e.message ?: "Unexpected error")
            }
        }
    }

    // ---------- player ----------

    fun play(songs: List<Song>, index: Int) {
        queue = songs
        player.setMediaItems(
            songs.map { MediaItem.Builder().setMediaId(it.id).setUri(api.baseUrl + it.streamUrl).build() },
            index, 0,
        )
        player.prepare()
        player.play()
    }

    fun togglePlay() {
        when {
            player.mediaItemCount == 0 -> state.value.songs.let { if (it.isNotEmpty()) play(it, 0) }
            player.isPlaying -> player.pause()
            else -> {
                if (player.playbackState == Player.STATE_IDLE) player.prepare()
                if (player.playbackState == Player.STATE_ENDED) player.seekTo(0, 0)
                player.play()
            }
        }
    }

    override fun onCleared() {
        eventsCall?.cancel()
        player.release()
    }

    companion object {
        /** 10.0.2.2 is the host PC as seen from the Android Studio emulator. */
        const val DEFAULT_SERVER = "http://10.0.2.2:3000"
    }
}
