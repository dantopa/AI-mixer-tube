# QuickJS, for the songs that YouTube only gives to whoever solves a puzzle written in its own JavaScript: yt-dlp hands it
# to the program `qjs` (see `runtimes` in pescador.py).
cmake_minimum_required(VERSION 3.22)
project(bagracho LANGUAGES C)

include(FetchContent)
set(QJS_BUILD_LIBC ON CACHE BOOL "" FORCE)
set(QJS_ENABLE_INSTALL OFF CACHE BOOL "" FORCE)
FetchContent_Declare(quickjs
    URL https://github.com/quickjs-ng/quickjs/archive/refs/tags/v0.19.0.tar.gz
    URL_HASH SHA256=99e20b45dc75293abad3a795957de1a5302e16bdbc707c93550aaf20c9891baf)
FetchContent_MakeAvailable(quickjs)

# Android only lets an app run the programs that come with it, and only takes along what looks like a library.
set_target_properties(qjs_exe PROPERTIES
    PREFIX "lib" SUFFIX ".so"
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_LIBRARY_OUTPUT_DIRECTORY}")
