package com.tunebox.app

import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.SeekBar
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.core.view.updatePadding
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.tabs.TabLayout
import com.tunebox.app.databinding.ActivityMainBinding
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import java.io.IOException

class MainActivity : AppCompatActivity() {
    private val vm: MainViewModel by viewModels()
    private lateinit var ui: ActivityMainBinding
    private lateinit var adapter: RowAdapter
    private var seeking = false

    private val pickAudio = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) upload(uri)
    }

    private val backToPlaylists = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = vm.closePlaylist()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ui = ActivityMainBinding.inflate(layoutInflater)
        setContentView(ui.root)
        ViewCompat.setOnApplyWindowInsetsListener(ui.root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            view.updatePadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        WindowCompat.getInsetsController(window, ui.root).apply { // light icons over the dark bars
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        onBackPressedDispatcher.addCallback(this, backToPlaylists)

        adapter = RowAdapter(lifecycleScope, { vm.api.bytes(it) }, ::onRowClick, ::onRowMenu)
        ui.list.adapter = adapter

        setUpControls()
        observe()
    }

    private fun setUpControls() {
        ui.tabs.getTabAt(vm.state.value.tab.ordinal)?.select()
        ui.tabs.addOnTabSelectedListener(object : TabLayout.OnTabSelectedListener {
            override fun onTabSelected(tab: TabLayout.Tab) = vm.selectTab(Tab.entries[tab.position])
            override fun onTabUnselected(tab: TabLayout.Tab) = Unit
            override fun onTabReselected(tab: TabLayout.Tab) = vm.closePlaylist()
        })
        ui.search.doAfterTextChanged { vm.search(it.toString().trim()) }
        ui.uploadButton.setOnClickListener { pickAudio.launch(arrayOf("audio/*")) }
        ui.newPlaylistButton.setOnClickListener { newPlaylist() }
        ui.serverButton.setOnClickListener { editServer() }
        ui.backButton.setOnClickListener { vm.closePlaylist() }

        ui.playButton.setOnClickListener { vm.togglePlay() }
        ui.nextButton.setOnClickListener { vm.player.seekToNext() }
        ui.prevButton.setOnClickListener { vm.player.seekToPrevious() }
        ui.seek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) = Unit
            override fun onStartTrackingTouch(bar: SeekBar) { seeking = true }
            override fun onStopTrackingTouch(bar: SeekBar) {
                seeking = false
                val duration = vm.player.duration
                if (duration > 0) vm.player.seekTo(duration * bar.progress / bar.max)
            }
        })
    }

    private fun observe() {
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch { vm.state.collect(::render) }
                launch { vm.messages.collect { Toast.makeText(this@MainActivity, it, Toast.LENGTH_SHORT).show() } }
                launch {
                    while (true) {
                        renderProgress()
                        delay(500)
                    }
                }
            }
        }
    }

    // ---------- rendering ----------

    private fun render(s: UiState) {
        val playlist = s.openPlaylist.takeIf { s.tab == Tab.PLAYLISTS }
        backToPlaylists.isEnabled = playlist != null

        ui.onAir.setText(if (s.online) R.string.on_air else R.string.off_air)
        ui.onAir.setBackgroundColor(ContextCompat.getColor(this, if (s.online) R.color.rust else R.color.slate))
        ui.search.isVisible = s.tab == Tab.LIBRARY
        ui.playlistHeader.isVisible = playlist != null
        ui.playlistTitle.text = playlist?.name

        val rows = visibleSongs(s)?.map { song ->
            val details = listOfNotNull(song.artist, song.duration?.let { formatTime(it * 1000L) }, resources.getQuantityString(R.plurals.plays, song.plays, song.plays))
            Row(song.id, song.title, details.joinToString(" · "), song.coverUrl, R.drawable.ic_cassette, song.id == s.nowPlaying?.id)
        } ?: s.playlists.map {
            Row(it.id, it.name, resources.getQuantityString(R.plurals.songs, it.songCount, it.songCount), null, R.drawable.ic_list, false)
        }
        adapter.submitList(rows)

        ui.message.isVisible = s.error != null || rows.isEmpty()
        ui.message.text = s.error ?: getString(
            when {
                s.tab == Tab.LIBRARY && s.query.isNotEmpty() -> R.string.no_results
                s.tab == Tab.LIBRARY -> R.string.empty_library
                playlist != null -> R.string.empty_playlist
                else -> R.string.empty_playlists
            }
        )

        ui.npTitle.text = s.nowPlaying?.title ?: getString(R.string.no_signal)
        ui.npArtist.text = s.nowPlaying?.artist ?: getString(R.string.pick_song)
        ui.playButton.setImageResource(if (s.isPlaying) R.drawable.ic_pause else R.drawable.ic_play)
    }

    private fun renderProgress() {
        val duration = vm.player.duration.coerceAtLeast(0) // unknown duration is negative
        ui.timeCurrent.text = formatTime(vm.player.currentPosition)
        ui.timeTotal.text = formatTime(duration)
        if (!seeking) ui.seek.progress = if (duration > 0) (vm.player.currentPosition * ui.seek.max / duration).toInt() else 0
    }

    private fun formatTime(ms: Long) = "%d:%02d".format(ms / 60000, ms / 1000 % 60)

    /** The songs on screen, or null when the screen shows the list of playlists. */
    private fun visibleSongs(s: UiState): List<Song>? = if (s.tab == Tab.LIBRARY) s.songs else s.openPlaylist?.songs

    // ---------- list actions ----------

    private fun onRowClick(position: Int) {
        val id = adapter.currentList[position].id
        val songs = visibleSongs(vm.state.value)
        if (songs == null) {
            vm.state.value.playlists.find { it.id == id }?.let(vm::open)
        } else {
            val index = songs.indexOfFirst { it.id == id }
            if (index >= 0) vm.play(songs, index)
        }
    }

    private fun onRowMenu(position: Int, anchor: View) {
        val id = adapter.currentList[position].id
        val s = vm.state.value
        val songs = visibleSongs(s)
        if (songs == null) {
            s.playlists.find { it.id == id }?.let { playlistMenu(it, anchor) }
        } else {
            songs.find { it.id == id }?.let { songMenu(it, s.openPlaylist.takeIf { s.tab == Tab.PLAYLISTS }, anchor) }
        }
    }

    private fun songMenu(song: Song, playlist: Playlist?, anchor: View) = popup(
        anchor,
        R.string.add_to_playlist to { choosePlaylist(song) },
        R.string.edit to { editSong(song) },
        if (playlist != null) {
            R.string.remove_from_playlist to { vm.action { vm.api.removeFromPlaylist(playlist.id, song.id) } }
        } else {
            R.string.delete to { confirmDelete(song.title) { vm.api.deleteSong(song.id) } }
        },
    )

    private fun playlistMenu(playlist: Playlist, anchor: View) = popup(
        anchor,
        R.string.play_all to {
            vm.action { vm.api.playlist(playlist.id).songs.let { if (it.isNotEmpty()) vm.play(it, 0) } }
        },
        R.string.rename to {
            form(R.string.rename, listOf("Name" to playlist.name)) { (name) ->
                vm.action { vm.api.renamePlaylist(playlist.id, name) }
            }
        },
        R.string.delete to { confirmDelete(playlist.name) { vm.api.deletePlaylist(playlist.id) } },
    )

    private fun popup(anchor: View, vararg items: Pair<Int, () -> Unit>) {
        PopupMenu(this, anchor).apply {
            items.forEachIndexed { i, (label, _) -> menu.add(0, i, i, label) }
            setOnMenuItemClickListener { items[it.itemId].second(); true }
            show()
        }
    }

    // ---------- dialogs ----------

    private fun form(title: Int, fields: List<Pair<String, String>>, onSave: (List<String>) -> Unit) {
        val margin = (20 * resources.displayMetrics.density).toInt()
        val inputs = fields.map { (hint, value) ->
            EditText(this).apply {
                this.hint = hint
                setText(value)
                setSingleLine()
            }
        }
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(margin, margin / 2, margin, 0)
            inputs.forEach(::addView)
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(title)
            .setView(layout)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.save) { _, _ -> onSave(inputs.map { it.text.toString().trim() }) }
            .show()
    }

    private fun confirmDelete(name: String, delete: suspend () -> Unit) {
        MaterialAlertDialogBuilder(this)
            .setTitle("Delete \"$name\" from the server?")
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.delete) { _, _ -> vm.action("Deleted", delete) }
            .show()
    }

    private fun editSong(song: Song) {
        val fields = listOf("Title" to song.title, "Artist" to song.artist, "Album" to song.album, "Genre" to song.genre)
        form(R.string.edit, fields) { (title, artist, album, genre) ->
            vm.action("Changes saved") {
                vm.api.updateSong(song.id, mapOf("title" to title, "artist" to artist, "album" to album, "genre" to genre))
            }
        }
    }

    private fun newPlaylist() = form(R.string.new_playlist, listOf("Name" to "")) { (name) ->
        vm.action("Playlist created") { vm.api.createPlaylist(name) }
    }

    private fun choosePlaylist(song: Song) {
        val playlists = vm.state.value.playlists
        if (playlists.isEmpty()) {
            Toast.makeText(this, "Create a playlist with + first", Toast.LENGTH_SHORT).show()
            return
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.add_to_playlist)
            .setItems(playlists.map { it.name }.toTypedArray()) { _, i ->
                vm.action("Added to playlist") { vm.api.addToPlaylist(playlists[i].id, song.id) }
            }
            .show()
    }

    private fun editServer() = form(R.string.server, listOf("URL" to vm.api.baseUrl)) { (input) ->
        val url = input.trimEnd('/')
        if (url.toHttpUrlOrNull() != null) vm.setServer(url)
        else Toast.makeText(this, "Invalid URL", Toast.LENGTH_SHORT).show()
    }

    // ---------- upload ----------

    private fun upload(uri: Uri) = vm.action("Song uploaded") {
        val (name, seconds) = withContext(Dispatchers.IO) { fileName(uri) to durationSeconds(uri) }
        val resolver = applicationContext.contentResolver
        val body = object : RequestBody() {
            override fun contentType(): MediaType? = resolver.getType(uri)?.toMediaTypeOrNull()
            override fun writeTo(sink: BufferedSink) {
                val input = resolver.openInputStream(uri) ?: throw IOException("Cannot read the file")
                input.source().use(sink::writeAll)
            }
        }
        vm.api.uploadSong(name, body, seconds)
    }

    private fun fileName(uri: Uri): String =
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        } ?: "song.mp3"

    private fun durationSeconds(uri: Uri): Long? = runCatching {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(this, uri)
            retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLong()?.div(1000)
        } finally {
            retriever.release()
        }
    }.getOrNull()
}
