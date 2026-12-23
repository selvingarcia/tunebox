package com.tunebox.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(val status: Int, message: String) : IOException(message)

/** Thin client for the TuneBox REST API (see docs/SPECIFICATIONS.md). */
class Api(val baseUrl: String) {
    private val http = OkHttpClient()

    // The event stream stays open; the server sends a ping every 15 s.
    private val streamHttp = http.newBuilder().readTimeout(40, TimeUnit.SECONDS).build()

    suspend fun songs(query: String): List<Song> =
        call("GET", url("api", "songs").newBuilder().addQueryParameter("q", query).build())
            .getJSONArray("songs").objects().map(Song::from)

    suspend fun updateSong(id: String, fields: Map<String, String>) {
        call("PUT", url("api", "songs", id), json(fields))
    }

    suspend fun deleteSong(id: String) {
        call("DELETE", url("api", "songs", id))
    }

    suspend fun countPlay(id: String) {
        call("POST", url("api", "songs", id, "play"), json(emptyMap()))
    }

    suspend fun uploadSong(fileName: String, audio: RequestBody, durationSeconds: Long?) {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("title", fileName.substringBeforeLast('.'))
            .apply { durationSeconds?.let { addFormDataPart("duration", it.toString()) } }
            .addFormDataPart("file", fileName, audio)
            .build()
        call("POST", url("api", "songs"), form)
    }

    suspend fun playlists(): List<Playlist> =
        call("GET", url("api", "playlists")).getJSONArray("playlists").objects().map(Playlist::from)

    suspend fun playlist(id: String): Playlist = Playlist.from(call("GET", url("api", "playlists", id)))

    suspend fun createPlaylist(name: String) {
        call("POST", url("api", "playlists"), json(mapOf("name" to name)))
    }

    suspend fun renamePlaylist(id: String, name: String) {
        call("PUT", url("api", "playlists", id), json(mapOf("name" to name)))
    }

    suspend fun deletePlaylist(id: String) {
        call("DELETE", url("api", "playlists", id))
    }

    suspend fun addToPlaylist(playlistId: String, songId: String) {
        call("POST", url("api", "playlists", playlistId, "songs"), json(mapOf("songId" to songId)))
    }

    suspend fun removeFromPlaylist(playlistId: String, songId: String) {
        call("DELETE", url("api", "playlists", playlistId, "songs", songId))
    }

    suspend fun bytes(path: String): ByteArray = withContext(Dispatchers.IO) {
        http.newCall(Request.Builder().url(baseUrl + path).build()).execute().use {
            if (!it.isSuccessful) throw ApiException(it.code, "HTTP ${it.code}")
            it.body!!.bytes()
        }
    }

    fun eventsCall(): Call = streamHttp.newCall(Request.Builder().url(url("api", "events")).build())

    /** Blocks reading Server-Sent Events, calling [onEvent] with each event name, until the stream ends. */
    fun readEvents(call: Call, onEvent: (String) -> Unit) {
        call.execute().use { response ->
            if (!response.isSuccessful) throw ApiException(response.code, "HTTP ${response.code}")
            val source = response.body!!.source()
            while (true) {
                val line = source.readUtf8Line() ?: return
                if (line.startsWith("event: ")) onEvent(line.removePrefix("event: "))
            }
        }
    }

    private fun url(vararg segments: String): HttpUrl =
        baseUrl.toHttpUrl().newBuilder().apply { segments.forEach(::addPathSegment) }.build()

    private fun json(fields: Map<String, String>): RequestBody =
        JSONObject(fields).toString().toRequestBody("application/json".toMediaType())

    private suspend fun call(method: String, url: HttpUrl, body: RequestBody? = null): JSONObject =
        withContext(Dispatchers.IO) {
            http.newCall(Request.Builder().url(url).method(method, body).build()).execute().use {
                val text = it.body!!.string()
                val data = runCatching { JSONObject(text) }.getOrElse { JSONObject() }
                if (!it.isSuccessful) throw ApiException(it.code, data.optString("error", "HTTP ${it.code}"))
                data
            }
        }
}
