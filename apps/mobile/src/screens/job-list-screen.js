import React from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View
} from "react-native";

export function JobListScreen({ jobs, loading, errorText, onRefresh, onSelectJob, onOpenConfig }) {
  return (
    <View style={styles.screen}>
      <View style={styles.headerRow}>
        <View>
          <Text style={styles.title}>Jobs</Text>
          <Text style={styles.subtitle}>Review-ready and in-flight work orders</Text>
        </View>
        <Pressable onPress={onOpenConfig} style={({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]}>
          <Text style={styles.secondaryButtonText}>Config</Text>
        </Pressable>
      </View>

      {errorText ? <Text style={styles.errorText}>{errorText}</Text> : null}

      <FlatList
        contentContainerStyle={jobs.length === 0 ? styles.emptyContent : styles.listContent}
        data={jobs}
        keyExtractor={(item) => item.id}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor="#e2e8f0" />}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => onSelectJob(item.id)}
            style={({ pressed }) => [styles.card, pressed && styles.buttonPressed]}
          >
            <Text style={styles.cardTitle}>{item.customer?.name || "Unnamed customer"}</Text>
            <Text style={styles.cardMeta}>{item.tradeType || "Unknown trade"}</Text>
            <Text style={styles.cardMeta}>Status: {item.status}</Text>
            <Text style={styles.cardMeta}>Job ID: {item.id}</Text>
          </Pressable>
        )}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>No jobs found</Text>
            <Text style={styles.emptyCopy}>
              Ensure backend is running and this token/org pair has jobs.
            </Text>
          </View>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#0b1020",
    paddingHorizontal: 16,
    paddingTop: 56
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 12
  },
  title: {
    color: "#f8fafc",
    fontSize: 30,
    fontWeight: "700"
  },
  subtitle: {
    color: "#93c5fd",
    marginTop: 2
  },
  secondaryButton: {
    backgroundColor: "#1e293b",
    borderColor: "#334155",
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8
  },
  secondaryButtonText: {
    color: "#e2e8f0",
    fontWeight: "600"
  },
  listContent: {
    paddingBottom: 24
  },
  card: {
    backgroundColor: "#111827",
    borderColor: "#273449",
    borderWidth: 1,
    borderRadius: 12,
    marginBottom: 12,
    padding: 14
  },
  cardTitle: {
    color: "#f8fafc",
    fontSize: 18,
    fontWeight: "600",
    marginBottom: 4
  },
  cardMeta: {
    color: "#cbd5e1",
    marginBottom: 2
  },
  emptyContent: {
    flexGrow: 1
  },
  emptyState: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24
  },
  emptyTitle: {
    color: "#f8fafc",
    fontSize: 18,
    fontWeight: "700"
  },
  emptyCopy: {
    color: "#94a3b8",
    marginTop: 8,
    textAlign: "center"
  },
  errorText: {
    color: "#fecaca",
    marginBottom: 12
  },
  buttonPressed: {
    opacity: 0.85
  }
});
