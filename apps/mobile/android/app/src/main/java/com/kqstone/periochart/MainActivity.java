package com.kqstone.periochart;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SherpaAsrPlugin.class);
        registerPlugin(AndroidTtsPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
