import java.util.Properties

plugins {
    alias(libs.plugins.android.application) // AGP 9 부터 코틀린 지원이 내장되어 kotlin-android 플러그인은 필요 없다
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.kotlin.compose)
}

// 서명 키: student-android/keystore.properties (저장소에 올리지 않음) 또는 CI 환경 변수
val keyProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
    System.getenv("SIGNING_STORE_FILE")?.let { put("storeFile", it) }
    System.getenv("SIGNING_STORE_PASSWORD")?.let { put("storePassword", it) }
    System.getenv("SIGNING_KEY_ALIAS")?.let { put("keyAlias", it) }
    System.getenv("SIGNING_KEY_PASSWORD")?.let { put("keyPassword", it) }
}
val hasSigning = listOf("storeFile", "storePassword", "keyAlias", "keyPassword").all { !keyProps.getProperty(it).isNullOrBlank() }

android {
    namespace = "com.studymate.student"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "com.studymate.student"
        minSdk = 26
        targetSdk = 35
        // CI가 VERSION_CODE(빌드 번호)를 넣어 준다. 업데이트 설치가 되려면 이 숫자가 계속 커져야 한다.
        versionCode = System.getenv("VERSION_CODE")?.toIntOrNull() ?: 1
        versionName = System.getenv("VERSION_NAME") ?: "1.0.0"
        // 자동 업데이트 주소. CI(GitHub Actions)가 저장소 이름을 넣어 준다. 비어 있으면 자동 업데이트 안 함
        val repo = System.getenv("GITHUB_REPOSITORY").orEmpty()
        // 구글 로그인: CI 가 저장소 변수(Variables)에서 넣어 준다. 비어 있으면 연결 코드로만 연결
        buildConfigField("String", "FIREBASE_API_KEY", "\"" + System.getenv("FIREBASE_API_KEY").orEmpty() + "\"")
        buildConfigField("String", "FIREBASE_PROJECT_ID", "\"" + System.getenv("FIREBASE_PROJECT_ID").orEmpty() + "\"")
        buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", "\"" + System.getenv("GOOGLE_WEB_CLIENT_ID").orEmpty() + "\"")
        buildConfigField("String", "UPDATE_BASE", "\"" + (if (repo.isBlank()) "" else "https://github.com/$repo/releases/download/student-app/") + "\"")
    }

    signingConfigs {
        if (hasSigning) {
            create("release") {
                storeFile = file(keyProps.getProperty("storeFile"))
                storePassword = keyProps.getProperty("storePassword")
                keyAlias = keyProps.getProperty("keyAlias")
                keyPassword = keyProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (hasSigning) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        isCoreLibraryDesugaringEnabled = true
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    // 화면 그림 테스트(Robolectric): 기기 없이 컴퓨터에서 화면을 PNG 로 그려 본다
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
    }

    packaging {
        resources {
            excludes += setOf(
                "/META-INF/{AL2.0,LGPL2.1}",
                "/META-INF/DEPENDENCIES",
                "/META-INF/LICENSE*",
                "/META-INF/NOTICE*",
                "/META-INF/INDEX.LIST",
                "/META-INF/versions/9/OSGI-INF/MANIFEST.MF",
            )
        }
    }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
    implementation(project(":core"))
    coreLibraryDesugaring(libs.desugar.jdk.libs)

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.camera.core)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.androidx.exifinterface)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.zxing.core)
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play)
    implementation(libs.googleid)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}
