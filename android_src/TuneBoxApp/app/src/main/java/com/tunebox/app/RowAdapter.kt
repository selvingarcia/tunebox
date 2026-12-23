package com.tunebox.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import com.tunebox.app.databinding.ItemRowBinding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A line of the list: a song or a playlist. */
data class Row(
    val id: String,
    val title: String,
    val subtitle: String,
    val coverUrl: String?,
    val icon: Int,
    val active: Boolean,
)

class RowAdapter(
    private val scope: CoroutineScope,
    private val loadCover: suspend (String) -> ByteArray,
    private val onClick: (Int) -> Unit,
    private val onMore: (Int, View) -> Unit,
) : ListAdapter<Row, RowAdapter.Holder>(Diff) {

    private val covers = LruCache<String, Bitmap>(60)

    class Holder(val binding: ItemRowBinding) : RecyclerView.ViewHolder(binding.root) {
        var coverJob: Job? = null
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
        val holder = Holder(ItemRowBinding.inflate(LayoutInflater.from(parent.context), parent, false))
        fun ifBound(run: (Int) -> Unit) {
            holder.bindingAdapterPosition.let { if (it != RecyclerView.NO_POSITION) run(it) }
        }
        holder.binding.root.setOnClickListener { ifBound(onClick) }
        holder.binding.more.setOnClickListener { view -> ifBound { onMore(it, view) } }
        return holder
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        val row = getItem(position)
        with(holder.binding) {
            title.text = row.title
            subtitle.text = row.subtitle
            root.isActivated = row.active
        }
        bindCover(holder, row)
    }

    private fun bindCover(holder: Holder, row: Row) {
        holder.coverJob?.cancel()
        val view = holder.binding.cover
        view.scaleType = ImageView.ScaleType.CENTER_INSIDE
        view.setImageResource(row.icon)
        val url = row.coverUrl ?: return
        holder.coverJob = scope.launch {
            val bitmap = covers.get(url) ?: runCatching { decode(loadCover(url)) }.getOrNull() ?: return@launch
            covers.put(url, bitmap)
            view.scaleType = ImageView.ScaleType.CENTER_CROP
            view.setImageBitmap(bitmap)
        }
    }

    /** Decodes a cover at roughly thumbnail size so that large images do not fill the memory. */
    private suspend fun decode(data: ByteArray): Bitmap? = withContext(Dispatchers.Default) {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(data, 0, data.size, options)
        options.inSampleSize = maxOf(1, minOf(options.outWidth, options.outHeight) / 192)
        options.inJustDecodeBounds = false
        BitmapFactory.decodeByteArray(data, 0, data.size, options)
    }

    private object Diff : DiffUtil.ItemCallback<Row>() {
        override fun areItemsTheSame(a: Row, b: Row) = a.id == b.id
        override fun areContentsTheSame(a: Row, b: Row) = a == b
    }
}
