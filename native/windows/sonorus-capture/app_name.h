// How the microphone watch names an app, apart from the Windows calls that
// gather the candidates, so it builds and is tested on any system
// (tests/native/capture_app_name.cpp).

#pragma once

#include <cwctype>
#include <string>

// "C:\\Program Files\\Zoom\\bin\\Zoom.exe" → "Zoom.exe"
inline std::wstring exe_file_name(const std::wstring& path) {
  const size_t slash = path.find_last_of(L"\\/");
  return slash == std::wstring::npos ? path : path.substr(slash + 1);
}

// "C:\\Program Files\\Zoom\\bin\\Zoom.exe" → "Zoom"
inline std::wstring exe_stem(const std::wstring& path) {
  std::wstring name = exe_file_name(path);
  const size_t dot = name.find_last_of(L'.');
  if (dot != std::wstring::npos && dot > 0) name.erase(dot);
  return name;
}

inline std::wstring lower(std::wstring s) {
  for (auto& c : s) c = static_cast<wchar_t>(std::towlower(c));
  return s;
}

inline std::wstring trimmed(const std::wstring& s) {
  const size_t first = s.find_first_not_of(L" \t");
  if (first == std::wstring::npos) return {};
  return s.substr(first, s.find_last_not_of(L" \t") - first + 1);
}

// A name a person would recognize, not a file name: apps from the Microsoft
// Store often carry their exe name as FileDescription ("SoundRec.exe" for
// Voice Recorder). A description that is the exe name without ".exe" stays:
// "Slack" for slack.exe is the better spelled of the two.
inline bool is_app_name(const std::wstring& candidate, const std::wstring& path) {
  const std::wstring name = lower(trimmed(candidate));
  if (name.empty() || name == lower(exe_file_name(path))) return false;
  return !(name.size() >= 4 && name.compare(name.size() - 4, 4, L".exe") == 0);
}

// The name of the app that runs `path`: the name the Start menu shows for a
// packaged app, else the exe's FileDescription, else the exe name without
// its extension.
inline std::wstring app_display_name(const std::wstring& package_name, const std::wstring& description,
                                     const std::wstring& path) {
  if (is_app_name(package_name, path)) return trimmed(package_name);
  if (is_app_name(description, path)) return trimmed(description);
  return exe_stem(path);
}
