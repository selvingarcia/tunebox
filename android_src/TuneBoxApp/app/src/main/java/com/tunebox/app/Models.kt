package com.tunebox.app

import org.json.JSONArray
import org.json.JSONObject

data class Song(
    val id: String,
    val title: String,
    val artist: String,
    val album: String,
    val genre: String,
    val duration: Int?,
    val plays: Int,
    val streamUrl: String,
    val coverUrl: String?,
) {
    companion object {
        fun from(o: JSONObject) = Song(
            id = o.getString("id"),
            title = o.getString("title"),
            artist = o.optString("artist"),
            album = o.optString("album"),
            genre = o.optString("genre"),
            duration = if (o.isNull("duration")) null else o.getInt("duration"),
            plays = o.optInt("plays"),
            streamUrl = o.getString("streamUrl"),
            coverUrl = if (o.isNull("coverUrl")) null else o.getString("coverUrl"),
        )
    }
}

data class Playlist(
    val id: String,
    val name: String,
    val description: String,
    val songCount: Int,
    val songs: List<Song>,
) {
    companion object {
        fun from(o: JSONObject) = Playlist(
            id = o.getString("id"),
            name = o.getString("name"),
            description = o.optString("description"),
            songCount = o.getInt("songCount"),
            songs = o.optJSONArray("songs")?.objects()?.map(Song::from).orEmpty(),
        )
    }
}

fun JSONArray.objects(): List<JSONObject> = (0 until length()).map(::getJSONObject)
