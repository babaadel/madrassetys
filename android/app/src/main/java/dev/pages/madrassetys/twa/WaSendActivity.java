package dev.pages.madrassetys.twa;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * يظهر في قائمة المشاركة للملفات PDF باسم «واتساب العميل». يقرأ رقم العميل من النص المرافق للمشاركة
 * على شكل [wa:22233445566] ثم يفتح واتساب على محادثة ذلك الرقم والملف مرفق، فتضغط إرسال فقط.
 * الملف يُنسخ مؤقتًا في ذاكرة التطبيق المؤقتة (cache) ويُحذف بعد يوم، ولا يُحفظ في التنزيلات.
 */
public class WaSendActivity extends Activity {
    private static final Pattern NUM = Pattern.compile("\\[wa:(\\d{8,15})(:d)?\\]");
    private static final String[] PKGS = {"com.whatsapp", "com.whatsapp.w4b"};

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            handle(getIntent());
        } catch (Throwable t) {
            toast("تعذّر فتح واتساب بالملف");
        }
        finish();
    }

    private void handle(Intent in) throws Exception {
        Uri src = in.getParcelableExtra(Intent.EXTRA_STREAM);
        if (src == null) {
            toast("لا يوجد ملف للإرسال");
            return;
        }
        String num = null;
        boolean dual = false;
        CharSequence[] texts = {in.getCharSequenceExtra(Intent.EXTRA_TEXT), in.getCharSequenceExtra(Intent.EXTRA_SUBJECT)};
        for (CharSequence t : texts) {
            if (t == null) continue;
            Matcher m = NUM.matcher(t);
            if (m.find()) {
                num = m.group(1);
                dual = m.group(2) != null;
                break;
            }
        }
        Uri out = copyToCache(src);
        if (dual) {
            chooseWhatsApp(out, num);
            return;
        }
        for (String pkg : PKGS) {
            Intent w = new Intent(Intent.ACTION_SEND);
            w.setType("application/pdf");
            w.setPackage(pkg);
            w.putExtra(Intent.EXTRA_STREAM, out);
            if (num != null) w.putExtra("jid", num + "@s.whatsapp.net");
            w.setClipData(ClipData.newRawUri("kashf", out));
            w.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try {
                startActivity(w);
                return;
            } catch (ActivityNotFoundException e) {
                // جرّب التطبيق التالي
            }
        }
        toast("واتساب غير مثبَّت على هذا الهاتف");
    }

    /**
     * عميل محادثته في الواتساب المزدوج: نعرض قائمة اختيار لا تضم إلا واتساب (والنسخة المزدوجة يضيفها النظام نفسه)،
     * فتختار منها الواتساب المزدوج وتُفتح محادثة العميل مباشرة والملف مرفق. باقي التطبيقات تُستبعد من القائمة.
     */
    private void chooseWhatsApp(Uri out, String num) {
        Intent w = new Intent(Intent.ACTION_SEND);
        w.setType("application/pdf");
        w.putExtra(Intent.EXTRA_STREAM, out);
        if (num != null) w.putExtra("jid", num + "@s.whatsapp.net");
        w.setClipData(ClipData.newRawUri("kashf", out));
        w.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

        Intent chooser = Intent.createChooser(w, "اختر واتساب العميل");
        if (Build.VERSION.SDK_INT >= 24) {
            List<ComponentName> exclude = new ArrayList<>();
            try {
                Intent q = new Intent(Intent.ACTION_SEND);
                q.setType("application/pdf");
                List<ResolveInfo> ris = getPackageManager().queryIntentActivities(q, PackageManager.MATCH_DEFAULT_ONLY);
                for (ResolveInfo ri : ris) {
                    String pkg = ri.activityInfo.packageName;
                    if (pkg.startsWith("com.whatsapp")) continue;
                    exclude.add(new ComponentName(pkg, ri.activityInfo.name));
                }
            } catch (Throwable ignored) {
            }
            if (!exclude.isEmpty()) {
                chooser.putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, exclude.toArray(new ComponentName[0]));
            }
        }
        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivity(chooser);
    }

    private Uri copyToCache(Uri src) throws Exception {
        File root = new File(getCacheDir(), "wa");
        root.mkdirs();
        cleanOld(root);
        File dir = new File(root, String.valueOf(System.currentTimeMillis()));
        dir.mkdirs();
        File f = new File(dir, safeName(src));
        InputStream is = getContentResolver().openInputStream(src);
        if (is == null) throw new IllegalStateException("no stream");
        OutputStream os = new FileOutputStream(f);
        try {
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
        } finally {
            try { os.close(); } catch (Exception ignored) { }
            try { is.close(); } catch (Exception ignored) { }
        }
        return FileProvider.getUriForFile(this, getPackageName() + ".wafile", f);
    }

    private String safeName(Uri src) {
        String name = null;
        Cursor c = null;
        try {
            c = getContentResolver().query(src, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        if (name == null || name.trim().isEmpty()) name = "Kashf.pdf";
        name = name.replaceAll("[^A-Za-z0-9._-]", "_");
        if (!name.toLowerCase().endsWith(".pdf")) name = name + ".pdf";
        return name;
    }

    private void cleanOld(File root) {
        File[] dirs = root.listFiles();
        if (dirs == null) return;
        long limit = System.currentTimeMillis() - 24L * 3600L * 1000L;
        for (File d : dirs) {
            if (d.lastModified() < limit) {
                File[] fs = d.listFiles();
                if (fs != null) for (File f : fs) f.delete();
                d.delete();
            }
        }
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }
}
