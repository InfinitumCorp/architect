package com.infinitum.architect;

import android.app.Activity;
import android.graphics.Color;
import android.util.DisplayMetrics;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

import com.google.android.gms.ads.AdListener;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.ump.ConsentInformation;
import com.google.android.ump.ConsentRequestParameters;
import com.google.android.ump.UserMessagingPlatform;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * AdMob for Architect: UMP consent first, then one adaptive banner in a collapsing slot under the
 * existing screens. The slot starts GONE and only becomes visible once a banner has actually loaded,
 * so with ads off, consent refused, or no fill, the app looks exactly as it did without ads.
 */
final class Ads {
    private final Activity activity;
    private final FrameLayout slot;
    private final AtomicBoolean started = new AtomicBoolean(false);
    private AdView banner;
    /** Grey plate behind the banner. No brand hue. */
    private static final int BANNER_BG = Color.parseColor("#eceff3");

    Ads(Activity activity, FrameLayout slot) {
        this.activity = activity;
        this.slot = slot;
        slot.setVisibility(View.GONE);
    }

    /** True when this build may show ads at all. */
    static boolean enabled() {
        return AdsConfig.ADS_ENABLED;
    }

    /** Ask for consent (UMP) and, when ads may be requested, load the banner. Safe to call more than once. */
    void start() {
        if (!enabled()) return;
        ConsentInformation consent = UserMessagingPlatform.getConsentInformation(activity);
        consent.requestConsentInfoUpdate(activity, new ConsentRequestParameters.Builder().build(),
            () -> UserMessagingPlatform.loadAndShowConsentFormIfRequired(activity, formError -> {
                if (consent.canRequestAds()) initAndLoad();
            }),
            requestError -> {
                // No consent answer this time; ads may still be allowed from an earlier answer.
                if (consent.canRequestAds()) initAndLoad();
            });
        // A consent answer from a previous launch lets ads load without waiting for the update.
        if (consent.canRequestAds()) initAndLoad();
    }

    private void initAndLoad() {
        if (!started.compareAndSet(false, true)) return;
        new Thread(() -> {
            MobileAds.initialize(activity, status -> {});
            activity.runOnUiThread(this::loadBanner);
        }).start();
    }

    private void loadBanner() {
        if (activity.isFinishing() || activity.isDestroyed()) return;
        banner = new AdView(activity);
        banner.setAdUnitId(AdsConfig.bannerUnit(activity));
        banner.setAdSize(adaptiveSize());
        banner.setContentDescription("Advertisement");
        banner.setBackgroundColor(BANNER_BG);
        slot.setBackgroundColor(BANNER_BG);
        banner.setAdListener(new AdListener() {
            @Override
            public void onAdLoaded() {
                slot.setVisibility(View.VISIBLE);
            }

            @Override
            public void onAdFailedToLoad(LoadAdError error) {
                slot.setVisibility(View.GONE);
            }
        });
        slot.removeAllViews();
        slot.addView(banner, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            android.view.Gravity.CENTER_HORIZONTAL));
        banner.loadAd(new AdRequest.Builder().build());
    }

    @SuppressWarnings("deprecation")
    private AdSize adaptiveSize() {
        DisplayMetrics m = activity.getResources().getDisplayMetrics();
        int widthDp = (int) (m.widthPixels / m.density);
        return AdSize.getCurrentOrientationAnchoredAdaptiveBannerAdSize(activity, widthDp);
    }

    void pause() {
        if (banner != null) banner.pause();
    }

    void resume() {
        if (banner != null) banner.resume();
    }

    void destroy() {
        if (banner != null) banner.destroy();
        banner = null;
        slot.removeAllViews();
        slot.setVisibility(View.GONE);
    }
}
