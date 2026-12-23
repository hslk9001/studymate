package com.studymate.student.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.core.Engine
import com.studymate.core.progressKey
import com.studymate.core.josa
import com.studymate.student.Clock
import com.studymate.student.LocalState
import com.studymate.student.Nav
import com.studymate.student.Policy

/**
 * 집중 시간에 오락 앱을 열려고 해서 되돌아왔을 때 뜨는 경고.
 * 선생님한테는 아직 알리지 않는다. 경고를 다 쓰고 또 열면 그때 잠기고 선생님한테 알림이 간다.
 */
@Composable
fun WarnDialog(st: LocalState, now: Long, nav: Nav) {
    if (nav.blocked.isBlank() || now - nav.blockedAt > 60_000) return
    val ctx = LocalContext.current
    val s = st.settings
    val focus = Policy.activeFocus(st, now)
    val dk = Clock.today(now).toString()
    val count = focus?.let { st.progress[progressKey(dk, it.id)]?.distractions } ?: 0
    val label = remember(nav.blocked) { Policy.appLabel(ctx, nav.blocked) }
    val ai = st.aiApps[nav.blocked]?.takeIf { it.entertainment && nav.blocked !in Policy.distractingList(st) }
    val warns = Engine.warningsBeforeLock(s)
    val locks = Engine.distractionLocks(s, count)
    val left = if (warns < 0) -1 else s.distractionLockThreshold - count

    val title = when {
        locks -> "${count}번째라 잠겨요"
        warns < 0 || count <= 0 -> "지금은 집중 시간이에요"
        else -> "경고 $count/$warns"
    }
    AlertDialog(
        onDismissRequest = { nav.blocked = "" },
        title = { Text(title, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = if (locks) C.Bad else C.Warn) },
        text = {
            Column {
                Text(
                    "지금은 「${focus?.title ?: "집중"}」 시간이에요" + (focus?.let { " (~${it.end})" } ?: "") + ".",
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.height(8.dp))
                Text("${josa(label, "은", "는")} 쉬는 시간에 써요.", fontSize = 17.sp)
                if (remember(nav.blocked) { Policy.elsewhere(ctx, nav.blocked) }) {
                    Spacer(Modifier.height(4.dp))
                    Text("보안 폴더 같은 숨긴 공간에만 있는 앱은 집중 시간에 열 수 없어요.", fontSize = 14.sp, color = C.Muted)
                } else if (ai != null) {
                    Spacer(Modifier.height(4.dp))
                    Text("AI가 오락 앱으로 판단했어요: ${ai.reason}", fontSize = 14.sp, color = C.Muted)
                }
                Spacer(Modifier.height(12.dp))
                Text(
                    when {
                        locks -> "경고를 ${count - 1}번 받고도 또 열어서 태블릿이 잠기고 ${s.managerName}한테 알림이 갔어요."
                        left < 0 -> "지금은 경고만 해요. 몇 번 열었는지는 ${josa(s.managerName, "이", "가")} 볼 수 있어요."
                        left == 1 -> "한 번 더 열면 태블릿이 잠기고 ${s.managerName}한테 알림이 가요."
                        else -> "앞으로 ${left}번 더 열면 태블릿이 잠기고 ${s.managerName}한테 알림이 가요."
                    },
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    color = if (locks || left == 1) C.Bad else C.Warn,
                )
            }
        },
        confirmButton = { TextButton({ nav.blocked = "" }) { Text("알겠어요, 다시 집중할게요", fontSize = 16.sp) } },
    )
}
