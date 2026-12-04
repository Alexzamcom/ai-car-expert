package com.aicarexpert.vio;

import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.opengl.GLSurfaceView;
import android.os.SystemClock;
import com.google.ar.core.Coordinates2d;
import com.google.ar.core.Frame;
import com.google.ar.core.Session;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

final class CameraView implements GLSurfaceView.Renderer {
    interface Host {
        Session session();
        int rotation();
        void frame(Frame frame, double fps);
        void failure(String message);
    }
    private final Host host;
    private final FloatBuffer vertices = buffer(-1, -1, 1, -1, -1, 1, 1, 1);
    private final FloatBuffer uv = buffer(0, 0, 0, 0, 0, 0, 0, 0);
    private int texture, program, width, height, rotation = -1;
    private boolean geometryChanged;
    private long lastFrameNs, fpsStart;
    private int frames;
    private double fps;
    private Session previousSession;

    CameraView(Host host) { this.host = host; }

    @Override public void onSurfaceCreated(GL10 ignored, EGLConfig config) {
        int[] textures = new int[1];
        GLES20.glGenTextures(1, textures, 0);
        texture = textures[0];
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        program = GLES20.glCreateProgram();
        GLES20.glAttachShader(program, shader(GLES20.GL_VERTEX_SHADER,
                "attribute vec2 p; attribute vec2 t; varying vec2 uv; void main(){gl_Position=vec4(p,0.,1.);uv=t;}"));
        GLES20.glAttachShader(program, shader(GLES20.GL_FRAGMENT_SHADER,
                "#extension GL_OES_EGL_image_external : require\nprecision mediump float; varying vec2 uv; uniform samplerExternalOES camera; void main(){gl_FragColor=texture2D(camera,uv);}"));
        GLES20.glLinkProgram(program);
        int[] linked = new int[1];
        GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, linked, 0);
        if (linked[0] == 0) {
            host.failure("OpenGL: " + GLES20.glGetProgramInfoLog(program));
            program = 0;
        }
        previousSession = null;
        geometryChanged = true;
    }

    @Override public void onSurfaceChanged(GL10 ignored, int w, int h) {
        width = w;
        height = h;
        geometryChanged = true;
        GLES20.glViewport(0, 0, w, h);
    }

    @Override public void onDrawFrame(GL10 ignored) {
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
        Session session = host.session();
        if (session == null || program == 0 || width == 0 || height == 0) return;
        try {
            int currentRotation = host.rotation();
            if (previousSession != session) {
                session.setCameraTextureName(texture);
                previousSession = session;
                geometryChanged = true;
                lastFrameNs = 0;
                fpsStart = 0;
                frames = 0;
                fps = 0;
            }
            boolean recalculate = geometryChanged || currentRotation != rotation;
            if (recalculate) {
                session.setDisplayGeometry(currentRotation, width, height);
                rotation = currentRotation;
                geometryChanged = false;
            }
            Frame frame = session.update();
            if (frame.getTimestamp() == 0) {
                geometryChanged = recalculate;
                return;
            }
            if (recalculate || frame.hasDisplayGeometryChanged()) {
                vertices.position(0);
                uv.position(0);
                frame.transformCoordinates2d(Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES, vertices,
                        Coordinates2d.TEXTURE_NORMALIZED, uv);
            }
            GLES20.glUseProgram(program);
            GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture);
            GLES20.glUniform1i(GLES20.glGetUniformLocation(program, "camera"), 0);
            attribute("p", vertices);
            attribute("t", uv);
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
            if (frame.getTimestamp() != lastFrameNs) {
                lastFrameNs = frame.getTimestamp();
                long now = SystemClock.elapsedRealtimeNanos();
                if (fpsStart == 0) fpsStart = now;
                frames++;
                if (now - fpsStart >= 1_000_000_000L) {
                    fps = frames * 1e9 / (now - fpsStart);
                    frames = 0;
                    fpsStart = now;
                }
                host.frame(frame, fps);
            }
        } catch (Exception error) {
            host.failure("ARCore: " + error.getClass().getSimpleName());
        }
    }

    private void attribute(String name, FloatBuffer data) {
        int index = GLES20.glGetAttribLocation(program, name);
        data.position(0);
        GLES20.glEnableVertexAttribArray(index);
        GLES20.glVertexAttribPointer(index, 2, GLES20.GL_FLOAT, false, 0, data);
    }

    private static int shader(int type, String source) {
        int id = GLES20.glCreateShader(type);
        GLES20.glShaderSource(id, source);
        GLES20.glCompileShader(id);
        return id;
    }

    private static FloatBuffer buffer(float... values) {
        FloatBuffer result = ByteBuffer.allocateDirect(values.length * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        result.put(values).position(0);
        return result;
    }
}
