package com.aicarexpert.vio;

import android.Manifest;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.ar.core.ArCoreApk;

@CapacitorPlugin(name = "VisualOdometry", permissions = @Permission(alias = "camera", strings = Manifest.permission.CAMERA))
public final class VisualOdometry extends Plugin {
    private VioCapture capture;
    private HandlerThread worker;
    private Handler workerHandler;
    private String active;
    private boolean foreground;
    private boolean installRequested;

    @PluginMethod
    public void prepare(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT < 29) {
                call.reject("unsupported");
            } else if (getPermissionState("camera") != PermissionState.GRANTED) {
                requestPermissionForAlias("camera", call, "cameraPermission");
            } else {
                install(call);
            }
        });
    }

    @PermissionCallback
    private void cameraPermission(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) install(call);
        else call.reject("permission");
    }

    private void install(PluginCall call) {
        try {
            var ar = ArCoreApk.getInstance();
            if (ar.checkAvailability(getContext()).isTransient()) {
                call.reject("checking");
                return;
            }
            if (ar.requestInstall(getActivity(), !installRequested) == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
                installRequested = true;
                call.reject("install");
            } else {
                installRequested = false;
                call.resolve();
            }
        } catch (Exception e) {
            installRequested = false;
            call.reject("unsupported");
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT < 29 || !foreground || getPermissionState("camera") != PermissionState.GRANTED) {
                call.reject("unavailable");
                return;
            }
            String id = call.getString("id");
            if (id == null || capture != null) {
                call.reject("busy");
                return;
            }
            if (worker == null) {
                worker = new HandlerThread("ace-vio");
                worker.start();
                workerHandler = new Handler(worker.getLooper());
            }
            active = id;
            capture = new VioCapture(getActivity(), workerHandler, data -> getActivity().runOnUiThread(() -> {
                if (!id.equals(active)) return;
                data.put("id", id);
                notifyListeners("sample", data);
            }), reason -> getActivity().runOnUiThread(() -> {
                if (id.equals(active)) interrupt(reason);
            }));
            capture.start();
            call.resolve();
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (active != null && active.equals(call.getString("id"))) close();
            call.resolve();
        });
    }

    @Override protected void handleOnResume() { foreground = true; }

    @Override protected void handleOnPause() {
        foreground = false;
        interrupt("background");
    }

    @Override protected void handleOnDestroy() {
        close();
        if (worker != null) worker.quitSafely();
    }

    private void interrupt(String reason) {
        if (active == null) return;
        JSObject event = new JSObject();
        event.put("id", active);
        event.put("reason", reason);
        close();
        notifyListeners("interrupted", event);
    }

    private void close() {
        if (capture != null) capture.stop();
        capture = null;
        active = null;
    }
}
