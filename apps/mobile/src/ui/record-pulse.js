import React, { useEffect, useRef } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { MOTION } from "./theme.js";

const e = React.createElement;

/**
 * Record pulse — scales the mic control while recording (motion trio #1).
 * Wraps children; inactive when `active` is false.
 */
export function RecordPulse({ active = false, children, style }) {
  const scale = useRef(new Animated.Value(MOTION.recordPulse.scaleFrom)).current;
  const loopRef = useRef(null);

  useEffect(() => {
    if (!active) {
      if (loopRef.current) {
        loopRef.current.stop();
        loopRef.current = null;
      }
      scale.setValue(MOTION.recordPulse.scaleFrom);
      return undefined;
    }

    const half = Math.max(120, Math.round(Number(MOTION.recordPulse.durationMs || 900) / 2));
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(scale, {
          toValue: MOTION.recordPulse.scaleTo,
          duration: half,
          useNativeDriver: true
        }),
        Animated.timing(scale, {
          toValue: MOTION.recordPulse.scaleFrom,
          duration: half,
          useNativeDriver: true
        })
      ])
    );
    loopRef.current = animation;
    animation.start();

    return () => {
      animation.stop();
      loopRef.current = null;
      scale.setValue(MOTION.recordPulse.scaleFrom);
    };
  }, [active, scale]);

  return e(
    View,
    { style: [styles.wrap, style] },
    e(
      Animated.View,
      {
        style: {
          transform: [{ scale }]
        }
      },
      children
    )
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignSelf: "stretch"
  }
});
