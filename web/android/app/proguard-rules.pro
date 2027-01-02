# Python calls these by their name (adentro.py).
-keep interface app.bagracho.Ears { *; }
-keep class * implements app.bagracho.Ears { *; }
-keep interface app.bagracho.Net { *; }
-keep class * implements app.bagracho.Net { *; }

# Both extractors look for these by their name, and Rhino, the JavaScript engine of one of them, does everything that way.
-keep class org.schabi.newpipe.extractor.timeago.patterns.** { *; }
-keep class dev.maxrave.pipepipe.extractor.timeago.patterns.** { *; }
-keep class org.mozilla.javascript.** { *; }
-keep class org.mozilla.classfile.ClassFileWriter
-dontwarn org.mozilla.javascript.tools.**
# What Android does not have, and a site that is not YouTube.
-dontwarn java.beans.**
-dontwarn jdk.dynalink.**
-dontwarn com.github.evermindzz.hlsdownloader.**
