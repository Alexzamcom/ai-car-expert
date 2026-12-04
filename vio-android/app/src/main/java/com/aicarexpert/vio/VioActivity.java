package com.aicarexpert.vio;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.opengl.GLSurfaceView;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;
import com.google.ar.core.ArCoreApk;
import com.google.ar.core.Camera;
import com.google.ar.core.CameraConfig;
import com.google.ar.core.CameraConfigFilter;
import com.google.ar.core.Config;
import com.google.ar.core.Frame;
import com.google.ar.core.Session;
import com.google.ar.core.TrackingState;
import java.io.BufferedWriter;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.Locale;

public final class VioActivity extends Activity implements CameraView.Host {
    private static final int CAMERA_REQUEST = 1, EXPORT_REQUEST = 2;
    private final Handler main = new Handler(Looper.getMainLooper());
    private GLSurfaceView preview;
    private TextView status;
    private Button record, export, reset;
    private Switch lite;
    private Session session;
    volatile Session runningSession;
    private boolean requestedInstall, resumed, surfaceResumed;
    private Odometry estimate = new Odometry();
    private Telemetry diagnostics;
    private long latestDisplay, latestUnavailable, recordStart;
    private volatile long latestFrameWall;
    private BufferedWriter writer;
    private final Object lock = new Object();
    private File lastLog;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        diagnostics = new Telemetry(this);
        lastLog = new File(getFilesDir(), "vio-trip.csv");
        FrameLayout root = new FrameLayout(this);
        preview = new GLSurfaceView(this);
        preview.setEGLContextClientVersion(2);
        preview.setRenderer(new CameraView(this));
        root.addView(preview);
        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        controls.setPadding(14, 8, 14, 8);
        controls.setBackgroundColor(0xD9000000);
        status = new TextView(this);
        status.setText("Проверка ARCore…");
        status.setTextSize(15);
        controls.addView(status);
        LinearLayout buttons = new LinearLayout(this);
        record = new Button(this);
        record.setText("Запись");
        record.setEnabled(false);
        record.setOnClickListener(v -> toggleRecording());
        buttons.addView(record);
        export = new Button(this);
        export.setText("Экспорт CSV");
        export.setEnabled(lastLog.isFile());
        export.setOnClickListener(v -> exportLog());
        buttons.addView(export);
        reset = new Button(this);
        reset.setText("Новый старт");
        reset.setOnClickListener(v -> {
            synchronized (lock) { estimate = new Odometry(); }
        });
        buttons.addView(reset);
        controls.addView(buttons);
        lite = new Switch(this);
        lite.setText("Облегчённый режим");
        lite.setOnCheckedChangeListener((button, enabled) -> restartCamera());
        controls.addView(lite);
        root.addView(controls, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));
        setContentView(root);
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        startCamera();
    }

    private void startCamera() {
        if (!resumed || runningSession != null) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            status.setText("Для одометрии нужен доступ к задней камере.");
            if (shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) {
                status.setOnClickListener(v -> requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_REQUEST));
            } else {
                requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_REQUEST);
            }
            return;
        }
        try {
            if (session == null) {
                ArCoreApk.Availability availability = ArCoreApk.getInstance().checkAvailability(this);
                if (availability.isTransient()) {
                    main.removeCallbacks(retry);
                    main.postDelayed(retry, 600);
                    return;
                }
                if (availability == ArCoreApk.Availability.UNSUPPORTED_DEVICE_NOT_CAPABLE) {
                    failure("ARCore не поддерживается на этой модели или прошивке");
                    return;
                }
                if (ArCoreApk.getInstance().requestInstall(this, !requestedInstall)
                        == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
                    requestedInstall = true;
                    status.setText("Установите Google Play Services for AR.");
                    return;
                }
                session = new Session(this);
                configureSession();
            }
            session.resume();
            runningSession = session;
            latestFrameWall = SystemClock.elapsedRealtime();
            main.postDelayed(checkFrameTimeout, 1400);
            preview.onResume();
            surfaceResumed = true;
            record.setEnabled(true);
            status.setText("ARCore ищет визуальные ориентиры…");
        } catch (Exception error) {
            failure("ARCore: " + error.getClass().getSimpleName());
            closeCamera();
        }
    }

    private final Runnable retry = this::startCamera;
    private final Runnable checkFrameTimeout = new Runnable() {
        @Override public void run() {
            if (runningSession == null) return;
            if (SystemClock.elapsedRealtime() - latestFrameWall > 1200) {
                synchronized (lock) {
                    if (SystemClock.elapsedRealtime() - latestFrameWall > 1200) {
                        var sample = estimate.unavailable(0, "camera_stalled");
                        var metrics = diagnostics.read(0);
                        write(sample, null, metrics);
                        display(sample, metrics);
                    }
                }
            }
            main.postDelayed(this, 800);
        }
    };

    private void configureSession() {
        CameraConfigFilter filter = new CameraConfigFilter(session)
                .setFacingDirection(CameraConfig.FacingDirection.BACK);
        if (lite.isChecked()) {
            filter.setTargetFps(EnumSet.of(CameraConfig.TargetFps.TARGET_FPS_30));
            filter.setDepthSensorUsage(EnumSet.of(CameraConfig.DepthSensorUsage.DO_NOT_USE));
            session.getSupportedCameraConfigs(filter).stream()
                    .min(Comparator.comparingLong(c -> (long)c.getTextureSize().getWidth() * c.getTextureSize().getHeight()))
                    .ifPresent(session::setCameraConfig);
        }
        Config config = new Config(session);
        config.setPlaneFindingMode(Config.PlaneFindingMode.DISABLED);
        config.setLightEstimationMode(Config.LightEstimationMode.DISABLED);
        config.setDepthMode(Config.DepthMode.DISABLED);
        config.setInstantPlacementMode(Config.InstantPlacementMode.DISABLED);
        config.setUpdateMode(Config.UpdateMode.BLOCKING);
        session.configure(config);
    }

    private void restartCamera() {
        closeCamera();
        startCamera();
    }

    private void closeCamera() {
        main.removeCallbacks(retry);
        main.removeCallbacks(checkFrameTimeout);
        runningSession = null;
        if (surfaceResumed) {
            preview.onPause();
            surfaceResumed = false;
        }
        if (session != null) {
            session.pause();
            session.close();
            session = null;
        }
        synchronized (lock) {
            Odometry.Sample item = estimate.unavailable(SystemClock.elapsedRealtimeNanos(), "session_closed");
            write(item, null, diagnostics.read(0));
        }
        record.setEnabled(false);
    }

    @Override protected void onPause() {
        resumed = false;
        closeCamera();
        stopRecording();
        super.onPause();
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == CAMERA_REQUEST && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) startCamera();
        else if (code == CAMERA_REQUEST) {
            status.setText("Камера недоступна. Разрешите доступ в настройках приложения.");
        }
    }

    @Override public void failure(String message) {
        runningSession = null;
        runOnUiThread(() -> {
            status.setText(message);
            record.setEnabled(false);
        });
    }

    @Override public Session session() { return runningSession; }
    @Override public int rotation() { return getWindowManager().getDefaultDisplay().getRotation(); }

    @Override public void frame(Frame frame, double fps) {
        latestFrameWall = SystemClock.elapsedRealtime();
        Camera camera = frame.getCamera();
        long ns = frame.getTimestamp();
        Odometry.Sample sample;
        Odometry.Pose pose = null;
        Telemetry.Metrics metrics;
        synchronized (lock) {
            if (camera.getTrackingState() == TrackingState.TRACKING) {
                var physical = camera.getPose();
                float[] forward = physical.getZAxis();
                double yaw = Math.hypot(forward[0], forward[2]) >= .45
                        ? Math.toDegrees(Math.atan2(-forward[0], forward[2])) : Double.NaN;
                pose = new Odometry.Pose(ns, physical.tx(), physical.ty(), physical.tz(), yaw);
                sample = estimate.update(pose);
            } else {
                sample = estimate.unavailable(ns, camera.getTrackingFailureReason().name());
            }
            if (sample == null) return;
            boolean unavailable = sample.quality().equals("unavailable");
            if (unavailable && ns - latestUnavailable < 450_000_000L) return;
            if (unavailable) latestUnavailable = ns;
            metrics = diagnostics.read(fps);
            write(sample, pose, metrics);
        }
        if (ns - latestDisplay < 150_000_000L) return;
        latestDisplay = ns;
        runOnUiThread(() -> {
            if (runningSession != null) display(sample, metrics);
        });
    }

    private void display(Odometry.Sample s, Telemetry.Metrics m) {
        String motion = s.stopped() == null ? "—" : s.stopped() ? "стоит" : "движется";
        String quality = switch (s.quality()) {
            case "tracking" -> "слежение";
            case "limited" -> "уточнение";
            default -> "нет измерения";
        };
        status.setText(String.format(Locale.ROOT, "%.1f м · %s км/ч · %s\nКурс %s° · Поворот %s° · %s (%s)\nFPS %.0f · CPU %.0f%% · PSS %.0f МБ · Thermal %d · Батарея %s°C · Разрывы %d",
                s.coveredM(), number(s.speedMps() == null ? null : s.speedMps() * 3.6), motion,
                number(s.headingDeg()), number(s.turnDeg()), quality, s.reason(), m.fps(), m.cpu(), m.pssMiB(), m.thermal(), number(m.batteryC()), s.gaps()));
    }

    private static String number(Double value) {
        return value == null ? "—" : String.format(Locale.ROOT, "%.1f", value);
    }

    private void toggleRecording() {
        synchronized (lock) {
            if (writer != null) {
                stopRecording();
                return;
            }
            try {
                writer = Files.newBufferedWriter(lastLog.toPath());
                writer.write("schema,elapsed_ms,frame_ns,x_m,y_m,z_m,raw_yaw_deg,covered_m,speed_mps,stopped,heading_deg,turn_deg,quality,gaps,reason,fps,process_cpu_pct,pss_mib,thermal,battery_c\n");
                recordStart = SystemClock.elapsedRealtime();
                record.setText("Остановить");
                export.setEnabled(false);
                reset.setEnabled(false);
                lite.setEnabled(false);
            } catch (IOException error) {
                stopRecording();
                toast("Не удалось сохранить журнал");
            }
        }
    }

    private void stopRecording() {
        synchronized (lock) {
            if (writer != null) {
                try { writer.close(); } catch (IOException ignored) {}
                writer = null;
            }
        }
        record.setText("Запись");
        reset.setEnabled(true);
        lite.setEnabled(true);
        export.setEnabled(lastLog.isFile());
    }

    private void write(Odometry.Sample s, Odometry.Pose p, Telemetry.Metrics m) {
        if (writer == null) return;
        try {
            writer.write(String.format(Locale.ROOT, "1,%d,%d,%s,%s,%s,%s,%.4f,%s,%s,%s,%s,%s,%d,%s,%.2f,%.2f,%.2f,%d,%s%n",
                    SystemClock.elapsedRealtime() - recordStart, s.ns(), p == null ? "" : p.x(),
                    p == null ? "" : p.y(), p == null ? "" : p.z(), p == null ? "" : p.yaw(),
                    s.coveredM(), csv(s.speedMps()), csv(s.stopped()), csv(s.headingDeg()), csv(s.turnDeg()),
                    s.quality(), s.gaps(), s.reason(), m.fps(), m.cpu(), m.pssMiB(), m.thermal(), csv(m.batteryC())));
            writer.flush();
        } catch (IOException error) {
            runOnUiThread(() -> {
                stopRecording();
                toast("Запись остановлена из-за ошибки хранилища");
            });
        }
    }

    private static String csv(Object value) { return value == null ? "" : value.toString(); }

    private void exportLog() {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("text/csv")
                .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE, "ace-vio-trip.csv");
        startActivityForResult(intent, EXPORT_REQUEST);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != EXPORT_REQUEST || result != RESULT_OK || data == null) return;
        Uri uri = data.getData();
        if (uri == null) return;
        try (var output = getContentResolver().openOutputStream(uri, "wt")) {
            if (output == null) throw new IOException("No output stream");
            Files.copy(lastLog.toPath(), output);
            toast("Журнал экспортирован");
        } catch (IOException error) {
            toast("Не удалось экспортировать журнал");
        }
    }

    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_SHORT).show(); }
}
