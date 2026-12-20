package com.studymate.student

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import androidx.exifinterface.media.ExifInterface
import com.studymate.core.PhotoHash
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.max
import kotlin.math.roundToInt

object PhotoUtil {
    class Prepared(val jpeg: ByteArray, val hash: String)

    /** Firestore 문서는 1MiB 까지라서 base64 로 늘어나는 걸 감안해 사진은 이 크기 아래로 맞춘다 */
    private const val MAX_BYTES = 560_000

    /**
     * 카메라가 저장한 JPEG 를 읽어서: 방향 바로잡기 → 긴 변 maxSide 로 줄이기 → JPEG 다시 압축 → 지문(dHash) 계산.
     */
    fun prepare(file: File, maxSide: Int = 1568): Prepared {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) sample *= 2
        val raw = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw IllegalStateException("사진을 읽지 못했어요")
        val rotated = rotate(raw, orientation(file))
        var bmp = scale(rotated, maxSide)
        var quality = 82
        var bytes = compress(bmp, quality)
        while (bytes.size > MAX_BYTES && quality > 55) {
            quality -= 9
            bytes = compress(bmp, quality)
        }
        while (bytes.size > MAX_BYTES) {
            bmp = scale(bmp, (max(bmp.width, bmp.height) * 0.8).roundToInt())
            bytes = compress(bmp, quality)
        }
        return Prepared(bytes, dHash(bmp))
    }

    /** 찍은 직후 확인용 미리보기 (방향 바로잡음) */
    fun preview(file: File, maxSide: Int = 1000): Bitmap {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) sample *= 2
        val raw = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw IllegalStateException("사진을 읽지 못했어요")
        return scale(rotate(raw, orientation(file)), maxSide)
    }

    private fun orientation(file: File): Int = try {
        ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    } catch (e: Exception) {
        ExifInterface.ORIENTATION_NORMAL
    }

    private fun rotate(b: Bitmap, o: Int): Bitmap {
        val m = Matrix()
        when (o) {
            ExifInterface.ORIENTATION_ROTATE_90 -> m.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> m.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> m.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> m.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> m.postScale(1f, -1f)
            else -> return b
        }
        return Bitmap.createBitmap(b, 0, 0, b.width, b.height, m, true)
    }

    private fun scale(b: Bitmap, maxSide: Int): Bitmap {
        val longSide = max(b.width, b.height)
        if (longSide <= maxSide) return b
        val r = maxSide.toFloat() / longSide
        return Bitmap.createScaledBitmap(b, (b.width * r).roundToInt().coerceAtLeast(1), (b.height * r).roundToInt().coerceAtLeast(1), true)
    }

    private fun compress(b: Bitmap, q: Int): ByteArray =
        ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.JPEG, q, it) }.toByteArray()

    fun dHash(b: Bitmap): String {
        val small = Bitmap.createScaledBitmap(b, PhotoHash.W, PhotoHash.H, true)
        val gray = IntArray(PhotoHash.W * PhotoHash.H)
        for (y in 0 until PhotoHash.H) for (x in 0 until PhotoHash.W) {
            val c = small.getPixel(x, y)
            gray[y * PhotoHash.W + x] = (Color.red(c) * 299 + Color.green(c) * 587 + Color.blue(c) * 114) / 1000
        }
        return PhotoHash.dHash(gray)
    }
}
