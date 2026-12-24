package com.studymate.student.ui

import android.Manifest
import android.content.pm.PackageManager
import android.util.Log
import android.view.Surface
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.UseCase
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.studymate.student.Store
import java.io.File
import java.util.concurrent.Executors

@Composable
fun CameraPermissionGate(content: @Composable () -> Unit) {
    val ctx = LocalContext.current
    var granted by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
    LaunchedEffect(Unit) { if (!granted) launcher.launch(Manifest.permission.CAMERA) }
    if (granted) {
        content()
    } else {
        Column(Modifier.fillMaxSize().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text("카메라 권한이 필요해요", fontSize = 20.sp)
            Gap()
            BigButton("카메라 허용하기", { launcher.launch(Manifest.permission.CAMERA) })
        }
    }
}

/**
 * 카메라 미리보기. analyzer 를 주면 QR 스캔용(사진 버튼 없음), 아니면 셔터 버튼으로 사진을 찍는다.
 * 갤러리에서 고르기는 일부러 없다 (예전 사진을 내지 못하게).
 */
@Composable
fun CameraView(
    modifier: Modifier = Modifier,
    onCaptured: (File) -> Unit = {},
    analyzer: ImageAnalysis.Analyzer? = null,
    hint: String = "",
) {
    val ctx = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val previewView = remember { PreviewView(ctx).apply { scaleType = PreviewView.ScaleType.FIT_CENTER } }
    val capture = remember { ImageCapture.Builder().setCaptureMode(ImageCapture.CAPTURE_MODE_MAXIMIZE_QUALITY).build() }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }

    DisposableEffect(owner, analyzer) {
        val future = ProcessCameraProvider.getInstance(ctx)
        var provider: ProcessCameraProvider? = null
        var gone = false
        future.addListener({
            if (gone) return@addListener // 켜지기 전에 화면을 나갔다. 여기서 켜면 카메라가 계속 켜져 있다
            try {
                val p = future.get()
                provider = p
                val preview = Preview.Builder().build()
                preview.setSurfaceProvider(previewView.surfaceProvider)
                val cases = mutableListOf<UseCase>(preview)
                if (analyzer != null) {
                    cases += ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()
                        .also { it.setAnalyzer(executor, analyzer) }
                } else {
                    cases += capture
                }
                val selector = if (p.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA
                p.unbindAll()
                p.bindToLifecycle(owner, selector, *cases.toTypedArray())
            } catch (e: Exception) {
                Log.e("StudyMate", "camera", e)
                error = "카메라를 열지 못했어요. 카메라를 쓰는 다른 앱을 끄고 다시 들어와 주세요."
            }
        }, ContextCompat.getMainExecutor(ctx))
        onDispose {
            gone = true
            provider?.unbindAll()
        }
    }
    DisposableEffect(Unit) { onDispose { executor.shutdown() } }

    Box(modifier.clip(androidx.compose.foundation.shape.RoundedCornerShape(20.dp)).background(Color.Black)) {
        AndroidView({ previewView }, Modifier.fillMaxSize())
        if (hint.isNotBlank()) {
            Text(
                hint,
                color = Color.White,
                fontSize = 16.sp,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(12.dp)
                    .background(Color(0x99000000), androidx.compose.foundation.shape.RoundedCornerShape(10.dp))
                    .padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }
        if (error.isNotBlank()) {
            Text(error, color = Color.White, modifier = Modifier.align(Alignment.Center).padding(24.dp))
        }
        if (analyzer == null) {
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .padding(20.dp)
                    .size(84.dp)
                    .clip(CircleShape)
                    .background(Color.White)
                    .border(6.dp, Color(0x55000000), CircleShape)
                    .clickable(enabled = !busy) {
                        busy = true
                        val f = File(Store.photosDir, "raw_${System.currentTimeMillis()}.jpg")
                        capture.targetRotation = previewView.display?.rotation ?: Surface.ROTATION_0
                        capture.takePicture(
                            ImageCapture.OutputFileOptions.Builder(f).build(),
                            ContextCompat.getMainExecutor(ctx),
                            object : ImageCapture.OnImageSavedCallback {
                                override fun onImageSaved(output: ImageCapture.OutputFileResults) {
                                    busy = false
                                    onCaptured(f)
                                }

                                override fun onError(exception: ImageCaptureException) {
                                    busy = false
                                    Log.e("StudyMate", "capture", exception)
                                    if (error.isBlank()) error = "사진을 찍지 못했어요. 다시 눌러 주세요."
                                }
                            },
                        )
                    },
                contentAlignment = Alignment.Center,
            ) {
                if (busy) CircularProgressIndicator(Modifier.size(40.dp))
            }
        }
    }
}

/** QR 코드 읽기 (ZXing). 처음 읽힌 값 하나만 넘긴다. */
class QrAnalyzer(private val onResult: (String) -> Unit) : ImageAnalysis.Analyzer {
    private val reader = MultiFormatReader().apply {
        setHints(mapOf(DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE), DecodeHintType.TRY_HARDER to true))
    }
    @Volatile private var done = false

    override fun analyze(image: ImageProxy) {
        try {
            if (done) return
            val plane = image.planes[0]
            val buf = plane.buffer
            val data = ByteArray(buf.remaining())
            buf.get(data)
            val source = PlanarYUVLuminanceSource(data, plane.rowStride, image.height, 0, 0, image.width, image.height, false)
            val result = reader.decodeWithState(BinaryBitmap(HybridBinarizer(source)))
            done = true
            onResult(result.text)
        } catch (_: NotFoundException) {
        } catch (e: Exception) {
            Log.w("StudyMate", "qr: ${e.message}")
        } finally {
            reader.reset()
            image.close()
        }
    }
}
