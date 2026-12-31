#!/bin/sh
# Installs the test app on a virtual phone, opens it, and fails if it stops.
# Then runs the tests in app/src/androidTest.
# Run by the Android workflow. Leaves pictures and the phone's log in "seen".
app=dev.anchorlight.sparrow
mkdir -p seen
adb install -r app/build/outputs/apk/debug/app-debug.apk || exit 1
adb logcat -c
adb shell am start -W -n "$app/com.google.androidbrowserhelper.trusted.LauncherActivity" -a android.intent.action.MAIN -c android.intent.category.LAUNCHER
sleep 5; adb exec-out screencap -p > seen/after-5-seconds.png
sleep 25; adb exec-out screencap -p > seen/after-30-seconds.png
adb logcat -d > seen/log.txt
echo "On screen:"; adb shell dumpsys activity activities | grep -E 'ResumedActivity' | head -3
echo "From the app:"; grep -E "TWA|SplashScreen|CustomTabs|AndroidRuntime|$app" seen/log.txt | tail -60
if grep -qE "Process: $app|ANR in $app" seen/log.txt; then echo "::error::The app stopped when it was opened."; exit 1; fi
if ! adb shell dumpsys activity activities | grep ResumedActivity | grep -qE "$app|chrome"; then echo "::error::The app is not on the screen."; exit 1; fi
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk || exit 1
adb shell am instrument -w "$app.test/androidx.test.runner.AndroidJUnitRunner" | tee seen/tests.txt
if ! grep -q "^OK (" seen/tests.txt; then echo "::error::A notification test failed."; exit 1; fi
