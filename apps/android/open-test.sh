#!/bin/sh
# Tries the test app on a virtual phone: opens it, runs the tests in
# app/src/androidTest, then sends it a real notification while it is closed.
# Run by the Android workflow. Leaves pictures and the phone's log in "seen".
app=dev.anchorlight.sparrow
fail() { adb logcat -d > seen/log.txt; echo "::error::$1"; exit 1; }
open() { adb shell am start -W -n "$app/.MainActivity" "$@"; }
# Sparrow crashing or freezing only shows in the log, because the boxes about it are turned off below.
steady() { adb logcat -d > seen/log.txt; grep -qE "Process: $app|ANR in $app" seen/log.txt && fail "The app stopped $1"; return 0; }
mkdir -p seen
# A slow virtual phone's own home screen can freeze, and its box would cover Sparrow and take the Back press.
adb shell settings put global hide_error_dialogs 1
adb install -r app/build/outputs/apk/debug/app-debug.apk || exit 1
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk || exit 1
adb logcat -c
open -a android.intent.action.MAIN -c android.intent.category.LAUNCHER
sleep 5; adb exec-out screencap -p > seen/after-5-seconds.png
sleep 20; adb exec-out screencap -p > seen/after-25-seconds.png
steady "when it was opened."
echo "From the app:"; grep -E "AndroidRuntime|chromium|$app" seen/log.txt | tail -40
adb shell dumpsys activity activities | grep ResumedActivity | grep -q "$app" || fail "The app is not on the screen."

# What is on the screen, in words. It must be Sparrow's own sign-in page.
seen() { adb shell uiautomator dump /sdcard/seen.xml > /dev/null 2>&1; adb shell cat /sdcard/seen.xml; }
for try in 1 2 3 4 5 6; do seen > seen/screen.xml; grep -qi 'password' seen/screen.xml && break; sleep 5; done
adb exec-out screencap -p > seen/page.png
grep -qi 'password' seen/screen.xml || fail "Sparrow's sign-in page did not appear."

# Turning the phone and going back must not stop it either.
adb shell settings put system accelerometer_rotation 0; adb shell settings put system user_rotation 1; sleep 3
adb exec-out screencap -p > seen/sideways.png
adb shell settings put system user_rotation 0; sleep 2
adb shell input keyevent BACK; sleep 2
adb shell dumpsys activity activities | grep ResumedActivity | grep -q "$app" && fail "Going back from the first page should leave the app."
steady "when the phone was turned or Back was pressed."

adb shell pm grant "$app" android.permission.POST_NOTIFICATIONS
adb shell am instrument -w "$app.test/androidx.test.runner.AndroidJUnitRunner" | tee seen/tests.txt
grep -q "^OK (" seen/tests.txt || fail "A test failed."

key=$(node push-test.mjs key)
for try in 1 2 3; do # a new virtual phone needs a moment before Google knows it
  adb shell am instrument -w -e key "$key" -e class "$app.PushTest" "$app.test/androidx.test.runner.AndroidJUnitRunner" | tee seen/push.txt
  grep -q "^OK (" seen/push.txt && break; sleep 20
done
grep -q "^OK (" seen/push.txt || fail "Google gave the phone no address for notifications."
device=$(adb logcat -d -s SparrowPushTest:I | sed -n 's/.*SparrowPushTest: //p' | tail -1 | tr -d '\r')
# The tests leave the app as if Force stop was used, and Android sends those nothing. Open and leave it.
open; sleep 8; adb shell input keyevent HOME; sleep 3; adb shell am kill "$app"; sleep 1
echo "Still running (should be empty): $(adb shell pidof $app)"
node push-test.mjs send "$device" || fail "The notification was refused."
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if adb shell dumpsys notification --noredact | grep -q "Sent while Sparrow was closed"; then
    adb shell cmd statusbar expand-notifications; sleep 2; adb exec-out screencap -p > seen/notification.png
    steady "when a notification arrived."; echo "The notification arrived."; exit 0
  fi
  sleep 3
done
fail "The notification never arrived."
