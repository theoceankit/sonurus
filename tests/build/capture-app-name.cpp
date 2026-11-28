// How the Windows capture helper names an app that holds the microphone
// (native/windows/sonorus-capture/app_name.h). Built and run with the host's
// C++ compiler by capture-app-name.test.js; prints each failed case and exits 1.

#include <cstdio>
#include <string>

#include "../../native/windows/sonorus-capture/app_name.h"

static int failures = 0;

static void expect(const wchar_t* label, const std::wstring& got, const std::wstring& want) {
  if (got == want) return;
  ++failures;
  std::fwprintf(stderr, L"%ls: got \"%ls\", want \"%ls\"\n", label, got.c_str(), want.c_str());
}

int main() {
  const std::wstring recorder =
      L"C:\\Program Files\\WindowsApps\\Microsoft.WindowsSoundRecorder_10.2103.28.0_x64__8wekyb3d8bbwe\\SoundRec.exe";
  expect(L"packaged app: the Start menu name", app_display_name(L"Voice Recorder", L"SoundRec.exe", recorder),
         L"Voice Recorder");
  expect(L"FileDescription that is the file name", app_display_name(L"", L"SoundRec.exe", recorder), L"SoundRec");
  expect(L"file name in another case", app_display_name(L"", L"soundrec.EXE", recorder), L"SoundRec");
  expect(L"another exe name as description", app_display_name(L"", L"Recorder.exe", recorder), L"SoundRec");
  expect(L"a package name that is a file name", app_display_name(L"SoundRec.exe", L"", recorder), L"SoundRec");
  expect(L"blank package name", app_display_name(L"  ", L"Voice Recorder", recorder), L"Voice Recorder");

  const std::wstring zoom = L"C:\\Users\\me\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe";
  expect(L"ordinary program", app_display_name(L"", L"Zoom Meetings", zoom), L"Zoom Meetings");
  expect(L"description padded", app_display_name(L"", L" Zoom Meetings\t", zoom), L"Zoom Meetings");
  expect(L"no description", app_display_name(L"", L"", zoom), L"Zoom");
  expect(L"description is the exe name without .exe",
         app_display_name(L"", L"Slack", L"C:\\Users\\me\\AppData\\Local\\slack\\slack.exe"), L"Slack");
  expect(L"browser", app_display_name(L"", L"Google Chrome",
                                      L"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"),
         L"Google Chrome");
  expect(L"packaged desktop app", app_display_name(L"Microsoft Teams", L"Microsoft Teams",
                                                   L"C:\\Program Files\\WindowsApps\\MSTeams_x64\\ms-teams.exe"),
         L"Microsoft Teams");

  expect(L"stem", exe_stem(L"C:\\a.b\\Zoom.exe"), L"Zoom");
  expect(L"stem without a folder", exe_stem(L"Zoom.exe"), L"Zoom");
  expect(L"stem with forward slashes", exe_stem(L"C:/apps/discord.exe"), L"discord");
  return failures ? 1 : 0;
}
