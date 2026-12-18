import type { ReactNode } from "react";
import { type ScrollViewProps, View } from "react-native";
import Animated from "react-native-reanimated";
import type { PullRefresh } from "./LargeTitleScreen";
import { ReadableColumn } from "./pane";
import { RefreshControl } from "./RefreshControl";
import { useTheme } from "./theme";

export interface TitleRow {
  key: string;
  render: () => ReactNode;
}

/** One native scroller owns both the title and the rows. Keep keys across page appends and selection changes. */
export function TitleRows({
  rows,
  children,
  tabPull,
  offset,
  ...scroll
}: ScrollViewProps & { rows: TitleRow[]; tabPull?: PullRefresh | undefined; offset?: number }) {
  const { colors } = useTheme();
  return (
    <Animated.FlatList
      keyboardDismissMode="on-drag"
      {...scroll}
      refreshControl={
        tabPull ? (
          <RefreshControl
            refreshing={tabPull.refreshing}
            onRefresh={tabPull.onRefresh}
            {...(offset === undefined
              ? {}
              : { progressViewOffset: offset, colors: [colors.ink], progressBackgroundColor: colors.raised })}
          />
        ) : (
          scroll.refreshControl
        )
      }
      data={rows}
      keyExtractor={(row) => row.key}
      ListHeaderComponent={<View>{children}</View>}
      renderItem={({ item }) => <ReadableColumn>{item.render()}</ReadableColumn>}
      initialNumToRender={14}
      maxToRenderPerBatch={8}
      windowSize={7}
    />
  );
}
