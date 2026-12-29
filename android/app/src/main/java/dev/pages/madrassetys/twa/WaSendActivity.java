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
 * يظهر في قائمة المشاركة للملفات PDF (ملف أو أكثر) باسم «واتساب العميل مباشرة». يقرأ رقم العميل من النص المرافق
 * للمشاركة على شكل [wa:22233445566] (أو [wa:22233445566:d] للواتساب المزدوج) ثم يفتح واتساب على محادثة ذلك الرقم
 * والملفات مرفقة، فتضغط إرسال فقط. الملفات تُنسخ مؤقتًا في ذاكرة التطبيق المؤقتة (cache) وتُحذف بعد يوم، ولا تُحفظ في التنزيلات.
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
        List<Uri> srcs = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(in.getAction())) {
            ArrayList<Uri> l = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (l != null) srcs.addAll(l);
        } else {
            Uri u = in.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) srcs.add(u);
        }
        if (srcs.isEmpty()) {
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
        List<Uri> outs = copyAllToCache(srcs);
        if (dual) {
            chooseWhatsApp(outs, num);
            return;
        }
        for (String pkg : PKGS) {
            Intent w = buildSend(outs, num);
            w.setPackage(pkg);
            try {
                startActivity(w);
                return;
            } catch (ActivityNotFoundException e) {
                // جرّب التطبيق التالي
            }
        }
        toast("واتساب غير مثبَّت على هذا الهاتف");
    }

    /** ملف واحد: ACTION_SEND، وأكثر من ملف: ACTION_SEND_MULTIPLE، ومعه jid لفتح محادثة الرقم مباشرة. */
    private Intent buildSend(List<Uri> outs, String num) {
        Intent w;
        if (outs.size() == 1) {
            w = new Intent(Intent.ACTION_SEND);
            w.putExtra(Intent.EXTRA_STREAM, outs.get(0));
        } else {
            w = new Intent(Intent.ACTION_SEND_MULTIPLE);
            w.putParcelableArrayListExtra(Intent.EXTRA_STREAM, new ArrayList<>(outs));
        }
        w.setType("application/pdf");
        if (num != null) w.putExtra("jid", num + "@s.whatsapp.net");
        ClipData cd = ClipData.newRawUri("kashf", outs.get(0));
        for (int i = 1; i < outs.size(); i++) cd.addItem(new ClipData.Item(outs.get(i)));
        w.setClipData(cd);
        w.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return w;
    }

    /**
     * عميل محادثته في الواتساب المزدوج: نعرض قائمة اختيار لا تضم إلا واتساب (والنسخة المزدوجة يضيفها النظام نفسه)،
     * فتختار منها الواتساب المزدوج وتُفتح محادثة العميل مباشرة والملفات مرفقة. باقي التطبيقات تُستبعد من القائمة.
     */
    private void chooseWhatsApp(List<Uri> outs, String num) {
        Intent w = buildSend(outs, num);
        Intent chooser = Intent.createChooser(w, "اختر واتساب العميل");
        if (Build.VERSION.SDK_INT >= 24) {
            List<ComponentName> exclude = new ArrayList<>();
            try {
                Intent q = new Intent(w.getAction());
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

    private List<Uri> copyAllToCache(List<Uri> srcs) throws Exception {
        File root = new File(getCacheDir(), "wa");
        root.mkdirs();
        cleanOld(root);
        File dir = new File(root, String.valueOf(System.currentTimeMillis()));
        dir.mkdirs();
        List<Uri> outs = new ArrayList<>();
        int i = 0;
        for (Uri src : srcs) {
            outs.add(copyOne(src, dir, i++));
        }
        return outs;
    }

    private Uri copyOne(Uri src, File dir, int idx) throws Exception {
        File f = new File(dir, safeName(src, idx));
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

    private String safeName(Uri src, int idx) {
        String name = null;
        Cursor c = null;
        try {
            c = getContentResolver().query(src, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        if (name == null || name.trim().isEmpty()) name = "Kashf" + (idx + 1) + ".pdf";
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
