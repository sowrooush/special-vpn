package app.specialvpn.client;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

final class Files {
    private Files() {
    }

    static String read(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            return new String(readAll(in, Integer.MAX_VALUE), StandardCharsets.UTF_8);
        }
    }

    static byte[] readAll(InputStream in, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[16384];
        for (int n; (n = in.read(b)) > 0; ) {
            out.write(b, 0, n);
            if (out.size() > limit) throw new IOException("too-big");
        }
        return out.toByteArray();
    }

    /** Written beside the target and renamed, so a crash leaves the old file intact. */
    static void write(File f, String text) throws IOException {
        File tmp = new File(f.getPath() + ".tmp");
        try (OutputStream out = new FileOutputStream(tmp)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
        if (!tmp.renameTo(f)) throw new IOException("rename failed: " + f.getName());
    }

    static void copy(InputStream in, File f) throws IOException {
        try (OutputStream out = new FileOutputStream(f)) {
            byte[] b = new byte[65536];
            for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
        }
    }
}
