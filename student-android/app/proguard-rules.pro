# 앱 상태 파일(state.json)과 서버 문서는 kotlinx.serialization 으로 읽고 쓴다.
# kotlinx.serialization 과 anthropic-java, OkHttp 는 자체 R8 규칙을 함께 배포한다.
-keepattributes *Annotation*, InnerClasses, Signature, EnclosingMethod, RuntimeVisibleAnnotations, AnnotationDefault

# 접근성 서비스, 기기 관리자 등은 매니페스트에서 참조되므로 R8 이 알아서 유지한다.
